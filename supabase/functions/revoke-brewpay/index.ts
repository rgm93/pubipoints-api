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

    const { transactionId, reason } = await req.json();

    console.log('Revoking transaction:', transactionId, 'Reason:', reason);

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
      .select('*')
      .eq('id', transactionId)
      .eq('status', 'validated')
      .single();

    if (txError || !transaction) {
      console.error('Transaction not found or not in validated state:', txError);
      return new Response(
        JSON.stringify({ error: 'Transaction not found or not in validated state' }),
        {
          status: 404,
          headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        },
      );
    }

    console.log('Found transaction:', transaction.id, 'Points:', transaction.points_earned);

    const pointsAmount = transaction.points_earned;
    const userId = transaction.user_id;
    const pubId = transaction.pub_id;

    // Revert points based on whether they were earned or spent
    if (pointsAmount > 0) {
      // Was earning points → deduct them
      console.log('Deducting points from user:', pointsAmount);

      const { data: currentPoints } = await supabase
        .from('user_pub_points')
        .select('points')
        .eq('user_id', userId)
        .eq('pub_id', pubId)
        .single();

      if (currentPoints) {
        const newPoints = Math.max(0, currentPoints.points - pointsAmount);
        const { error: pointsError } = await supabase
          .from('user_pub_points')
          .update({
            points: newPoints,
            updated_at: new Date().toISOString(),
          })
          .eq('user_id', userId)
          .eq('pub_id', pubId);

        if (pointsError) {
          console.error('Error deducting points:', pointsError);
          throw pointsError;
        }

        console.log('Points deducted successfully, new total:', newPoints);

        // Also update total_points_earned in profile
        const { data: profileData } = await supabase
          .from('profiles')
          .select('total_points_earned')
          .eq('id', userId)
          .single();

        if (profileData) {
          const newTotalEarned = Math.max(0, profileData.total_points_earned - pointsAmount);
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
      }
    } else if (pointsAmount < 0) {
      // Was spending points → refund them
      const refundAmount = Math.abs(pointsAmount);
      console.log('Refunding points to user:', refundAmount);

      const { data: currentPoints } = await supabase
        .from('user_pub_points')
        .select('points')
        .eq('user_id', userId)
        .eq('pub_id', pubId)
        .maybeSingle();

      const newTotalPoints = (currentPoints?.points || 0) + refundAmount;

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
        console.error('Error refunding points:', pointsError);
        throw pointsError;
      }

      console.log('Points refunded successfully, new total:', newTotalPoints);
    }

    // Mark transaction as revoked
    const { error: updateError } = await supabase
      .from('brewpay_transactions')
      .update({
        status: 'revoked',
        revoked_by: waiterId,
        revoked_at: new Date().toISOString(),
        revocation_reason: reason,
      })
      .eq('id', transactionId);

    if (updateError) {
      console.error('Error updating transaction:', updateError);
      throw updateError;
    }

    console.log('Transaction revoked successfully');

    // Get pub name for notification
    const { data: pubData } = await supabase.from('pubs').select('name').eq('id', pubId).single();

    const pubName = pubData?.name || 'Unknown Pub';

    // Create notification for the user
    // Store minimal data, frontend handles translation based on user's language
    const notificationTitle = pointsAmount > 0 ? 'points_revoked' : 'points_refunded';
    const notificationMessage = '';

    const { error: notificationError } = await supabase.from('notifications').insert({
      user_id: userId,
      type: pointsAmount > 0 ? 'warning' : 'info',
      title: notificationTitle,
      message: notificationMessage,
      metadata: {
        transaction_id: transactionId,
        points_amount: pointsAmount,
        reason: reason,
        revoked_by: waiterId,
        pub_name: pubName,
      },
    });

    if (notificationError) {
      console.error('Error creating notification:', notificationError);
      // Continue anyway, notification is not critical
    } else {
      console.log('Notification created successfully');
    }

    return new Response(
      JSON.stringify({
        success: true,
        transaction: {
          id: transaction.id,
          pointsRevoked: pointsAmount,
          reason,
        },
      }),
      { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } },
    );
  } catch (error: unknown) {
    const errorMessage = error instanceof Error ? error.message : 'Unknown error';

    console.error('Revocation error:', error);
    return new Response(JSON.stringify({ error: errorMessage || 'Unknown error' }), {
      status: 500,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }
});
