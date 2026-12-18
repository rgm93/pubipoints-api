import { serve } from 'https://deno.land/std@0.168.0/http/server.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

serve(async req => {
  // Handle CORS preflight requests
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    const supabase = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '',
    );

    const body = await req.json();
    const { transactionCode } = body;

    console.log(
      'Validating transaction with code:',
      transactionCode,
      'type:',
      typeof transactionCode,
    );

    // Get the waiter's user ID from the auth header
    const authHeader = req.headers.get('Authorization');
    if (!authHeader) {
      throw new Error('No authorization header');
    }

    const token = authHeader.replace('Bearer ', '');
    const {
      data: { user },
      error: authError,
    } = await supabase.auth.getUser(token);

    if (authError || !user) {
      console.error('Auth error:', authError);
      throw new Error('Unauthorized');
    }

    const waiterId = user.id;
    console.log('Waiter ID:', waiterId);

    // Find the transaction
    const { data: transaction, error: txError } = await supabase
      .from('brewpay_transactions')
      .select(
        `
        *, 
        profiles!brewpay_transactions_user_id_fkey(id, email),
        products(id, name)
      `,
      )
      .eq('transaction_code', String(transactionCode).trim())
      .eq('status', 'pending')
      .maybeSingle();

    if (txError) {
      console.error('Transaction query error:', txError);
    }
    console.log('Transaction found:', !!transaction, 'error:', txError?.message);

    if (txError || !transaction) {
      console.error('Transaction not found:', txError?.message);
      return new Response(JSON.stringify({ error: 'Transaction not found or already validated' }), {
        status: 404,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    console.log('Found transaction:', transaction.id);

    // Check if transaction is expired
    if (new Date(transaction.expires_at) < new Date()) {
      console.log('Transaction expired');
      await supabase
        .from('brewpay_transactions')
        .update({ status: 'expired' })
        .eq('id', transaction.id);

      return new Response(JSON.stringify({ error: 'Transaction expired' }), {
        status: 400,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    const isPointsPayment = transaction.points_earned < 0;
    const pointsAmount = transaction.points_earned;
    const userId = transaction.user_id;
    const pubId = transaction.pub_id;
    let finalPoints = 0;
    let amountToCharge = Math.abs(pointsAmount);
    let levelAdjusted = false;

    console.log('Is points payment:', isPointsPayment, 'Points amount:', pointsAmount);

    // Handle points update (skipped for free birthday gifts — points_earned = 0)
    if (pointsAmount === 0) {
      console.log('Zero-points transaction (birthday gift) — no points update');
    } else if (isPointsPayment) {

    // ── Anti-fraude: el importe de un pago con puntos lo resuelve el servidor ──
    // El importe nace en el cliente y no es de confianza: si la transacción
    // referencia un producto o promoción, el precio real se recalcula aquí con
    // el nivel del usuario (precios por nivel + nivel mínimo). Si difiere del
    // importe del cliente, se cobra el correcto y se corrige la transacción.
    const itemId = transaction.product_id ?? transaction.promotion_id ?? null;
    const itemTable = transaction.product_id
      ? 'products'
      : transaction.promotion_id
        ? 'promotions'
        : null;
    if (isPointsPayment && itemTable && itemId) {
      const { data: item } = await supabase
        .from(itemTable)
        .select('points_cost, level_prices, min_level')
        .eq('id', itemId)
        .maybeSingle();
      if (item) {
        const { data: userLevel } = await supabase.rpc('get_user_level', {
          p_user_id: userId,
          p_pub_id: pubId,
        });
        const level = userLevel ?? 'chapa';
        if (item.min_level) {
          const { data: userRank } = await supabase.rpc('level_rank', { p_level: level });
          const { data: minRank } = await supabase.rpc('level_rank', { p_level: item.min_level });
          if ((userRank ?? 0) < (minRank ?? 0)) {
            console.log('Level too low:', level, 'requires', item.min_level);
            return new Response(JSON.stringify({ error: 'level_too_low', required_level: item.min_level }), {
          status: 403,
          headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        });
          }
        }
        const { data: resolved } = await supabase.rpc('resolve_level_price', {
          p_level_prices: item.level_prices,
          p_base_price: item.points_cost ?? 0,
          p_level: level,
        });
        if (typeof resolved === 'number') {
          amountToCharge = resolved;
          levelAdjusted = amountToCharge !== Math.abs(pointsAmount);
          if (levelAdjusted) {
            console.log('Price corrected server-side:', Math.abs(pointsAmount), '->', amountToCharge);
          }
        }
      }
    }

      // Deduct points from user
      console.log('Deducting points from user');

      // Get current points
      const { data: currentPoints } = await supabase
        .from('user_pub_points')
        .select('points')
        .eq('user_id', userId)
        .eq('pub_id', pubId)
        .single();

      if (!currentPoints || currentPoints.points < amountToCharge) {
        return new Response(JSON.stringify({ error: 'Insufficient points' }), {
          status: 400,
          headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        });
      }

      // Deduct points
      const { error: pointsError } = await supabase
        .from('user_pub_points')
        .update({
          points: currentPoints.points - amountToCharge,
          updated_at: new Date().toISOString(),
        })
        .eq('user_id', userId)
        .eq('pub_id', pubId);

      if (pointsError) {
        console.error('Error deducting points:', pointsError);
        throw pointsError;
      }

      finalPoints = currentPoints.points - amountToCharge;
      console.log('Points deducted successfully');
    } else {
      // Add points to user
      console.log('Adding points to user');

      // Get current points
      const { data: currentPoints } = await supabase
        .from('user_pub_points')
        .select('points')
        .eq('user_id', userId)
        .eq('pub_id', pubId)
        .maybeSingle();

      const newTotalPoints = (currentPoints?.points || 0) + pointsAmount;

      // Update or insert points
      const { error: pointsError } = await supabase.from('user_pub_points').upsert(
        {
          user_id: userId,
          pub_id: pubId,
          points: newTotalPoints,
          updated_at: new Date().toISOString(),
        },
        {
          onConflict: 'user_id,pub_id',
        },
      );

      if (pointsError) {
        console.error('Error adding points:', pointsError);
        throw pointsError;
      }

      finalPoints = newTotalPoints;
      console.log('Points added successfully, new total:', newTotalPoints);

      // Update totalPointsEarned in profile (only when earning points, not deducting)
      // Get current total_points_earned
      const { data: profileData } = await supabase
        .from('profiles')
        .select('total_points_earned')
        .eq('id', userId)
        .single();

      const currentTotalEarned = profileData?.total_points_earned || 0;
      const newTotalEarned = currentTotalEarned + pointsAmount;

      const { error: profileError } = await supabase
        .from('profiles')
        .update({ total_points_earned: newTotalEarned })
        .eq('id', userId);

      if (profileError) {
        console.error('Error updating total points earned:', profileError);
        // Continue anyway, this is not critical
      } else {
        console.log('Total points earned updated:', newTotalEarned);
      }
    }

    // Update transaction status
    const { error: updateError } = await supabase
      .from('brewpay_transactions')
      .update({
        status: 'validated',
        validated_by: waiterId,
        validated_at: new Date().toISOString(),
        ...(levelAdjusted ? { points_earned: -amountToCharge } : {}),
      })
      .eq('id', transaction.id);

    if (updateError) {
      console.error('Error updating transaction:', updateError);
      throw updateError;
    }

    console.log('Transaction validated successfully');

    // Birthday gift: claim the linked reward (pub decides which drink is
    // served — product stays null on the transaction).
    if (transaction.birthday_reward_id) {
      const { data: reward, error: rewardError } = await supabase
        .from('birthday_rewards')
        .update({
          status: 'claimed',
          pub_id: pubId,
          transaction_id: transaction.id,
          redeemed_at: new Date().toISOString(),
          redeemed_by: waiterId,
        })
        .eq('id', transaction.birthday_reward_id)
        .eq('status', 'available')
        // birthday rewards bind the pub at claim; pub gifts are bound at grant
        .or(`pub_id.is.null,pub_id.eq.${pubId}`)
        .select('kind')
        .single();
      if (rewardError) {
        console.warn('Birthday reward claim failed:', rewardError);
      }
      const isPubGift = reward?.kind === 'pub_gift';
      await supabase.from('notifications').insert({
        user_id: userId,
        type: 'success',
        title: '¡Que lo disfrutes! 🎂',
        message: isPubGift
          ? 'Tu consumición de regalo ha sido validada — a disfrutarla'
          : 'Tu consumición de cumpleaños ha sido validada — brinda por tu año',
        metadata: {
          kind: isPubGift ? 'pub_gift_claimed' : 'birthday_gift_claimed',
          reward_id: transaction.birthday_reward_id,
        },
      });
    }

    // Wallet pass updates are handled by the user_pub_points DB trigger
    // (update-wallet-pass edge function) — covers every mutation path.

    return new Response(
      JSON.stringify({
        success: true,
        transaction: {
          id: transaction.id,
          points: pointsAmount,
          isPointsPayment,
          customer: transaction.profiles?.email,
        },
      }),
      { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } },
    );
  } catch (error: unknown) {
    const errorMessage = error instanceof Error ? error.message : 'Unknown error';

    console.error('Validation error:', error);
    return new Response(JSON.stringify({ error: errorMessage }), {
      status: 500,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }
});
