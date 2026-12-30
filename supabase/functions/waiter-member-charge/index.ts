import { serve } from 'https://deno.land/std@0.168.0/http/server.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

const json = (payload: unknown, status = 200) =>
  new Response(JSON.stringify(payload), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });

// Acción del camarero tras escanear el QR del socio:
//   grant_product     → otorga puntos del producto (transacción validada)
//   redeem_promotion  → cobra puntos (precio por nivel resuelto en servidor)
//   redeem_voucher    → canjea un vale de premio de sorteo
// El token del socio rota tras cada gasto — un QR copiado muere al usarse.
serve(async req => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    const supabase = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '',
    );

    const authHeader = req.headers.get('Authorization');
    if (!authHeader) throw new Error('No authorization header');

    const {
      data: { user },
      error: authError,
    } = await supabase.auth.getUser(authHeader.replace('Bearer ', ''));
    if (authError || !user) throw new Error('Unauthorized');

    const body = await req.json();
    const { token, pub_id: pubId, action, product_id, promotion_id, voucher_id } = body;

    if (!pubId || !action) throw new Error('pub_id y action requeridos');
    if (!token && action !== 'redeem_voucher') throw new Error('token requerido');

    // El camarero debe pertenecer al pub.
    const { data: waiterProfile } = await supabase
      .from('profiles')
      .select('pub_id, role')
      .eq('id', user.id)
      .single();

    if (!waiterProfile || !['waiter', 'owner'].includes(waiterProfile.role) || waiterProfile.pub_id !== pubId) {
      return json({ error: 'waiter_pub_mismatch' }, 403);
    }

    const { data: memberToken } = token
      ? await supabase
          .from('member_qr_tokens')
          .select('id, user_id')
          .eq('pub_id', pubId)
          .eq('token', token)
          .maybeSingle()
      : { data: null };

    // El canje de vale identifica al socio por el propio vale; el resto de
    // acciones exigen token de socio válido.
    let userId = memberToken?.user_id as string | undefined;
    if (action === 'redeem_voucher' && !userId) {
      const { data: v } = await supabase
        .from('raffle_vouchers')
        .select('user_id')
        .eq('id', voucher_id)
        .eq('pub_id', pubId)
        .maybeSingle();
      if (v) userId = v.user_id;
    }
    if (!userId) {
      return json({ error: 'token_invalid_or_rotated' }, 404);
    }

    const txCode = () => `QR-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;

    const rotateToken = async () => {
      if (!memberToken) return;
      await supabase
        .from('member_qr_tokens')
        .update({
          token: crypto.randomUUID().replaceAll('-', ''),
          rotated_at: new Date().toISOString(),
        })
        .eq('id', memberToken.id);
    };

    const getBalance = async () => {
      const { data } = await supabase
        .from('user_pub_points')
        .select('points')
        .eq('user_id', userId)
        .eq('pub_id', pubId)
        .maybeSingle();
      return data?.points ?? 0;
    };

    const notify = async (title: string, message: string, metadata: Record<string, unknown>) => {
      await supabase.from('notifications').insert({
        user_id: userId,
        type: 'success',
        title,
        message,
        metadata,
      });
    };

    // Otorgar/cobrar puntos vía QR requiere que el pub tenga el modo QR
    // (validation_mode 'qr' o 'both').
    if (action !== 'redeem_voucher') {
      const { data: pubRow } = await supabase
        .from('pubs')
        .select('validation_mode')
        .eq('id', pubId)
        .single();
      if (!['qr', 'both'].includes(pubRow?.validation_mode ?? '')) {
        return json({ error: 'qr_mode_disabled' }, 403);
      }
    }

    // ── Otorgar puntos por un producto ────────────────────────────────
    if (action === 'grant_product') {
      const { data: product } = await supabase
        .from('products')
        .select('id, name, points_earned, points_earned_override, min_level')
        .eq('id', product_id)
        .eq('pub_id', pubId)
        .single();

      if (!product) return json({ error: 'product_not_found' }, 404);

      const earned = product.points_earned_override ?? product.points_earned ?? 0;
      if (earned <= 0) return json({ error: 'product_grants_no_points' }, 400);

      const { data: tx, error: txError } = await supabase
        .from('brewpay_transactions')
        .insert({
          user_id: userId,
          pub_id: pubId,
          product_id: product.id,
          points_earned: earned,
          transaction_code: txCode(),
          qr_data: token,
          status: 'validated',
          validation_method: 'qr',
          validated_by: user.id,
          validated_at: new Date().toISOString(),
        })
        .select('id')
        .single();
      if (txError) throw txError;

      const balance = await getBalance();
      const newTotal = balance + earned;
      await supabase.from('user_pub_points').upsert(
        { user_id: userId, pub_id: pubId, points: newTotal, updated_at: new Date().toISOString() },
        { onConflict: 'user_id,pub_id' },
      );

      const { data: prof } = await supabase
        .from('profiles')
        .select('total_points_earned')
        .eq('id', userId)
        .single();
      await supabase
        .from('profiles')
        .update({ total_points_earned: (prof?.total_points_earned || 0) + earned })
        .eq('id', userId);

      await notify('Puntos recibidos', `Has ganado ${earned} puntos en ${product.name}`, {
        kind: 'qr_grant',
        product_id: product.id,
        transaction_id: tx.id,
      });

      return json({ success: true, action, points: earned, new_balance: newTotal });
    }

    // ── Canjear promoción cobrando puntos ─────────────────────────────
    if (action === 'redeem_promotion') {
      const { data: promo } = await supabase
        .from('promotions')
        .select('id, name, points_cost, min_level, level_prices, status, start_date, end_date')
        .eq('id', promotion_id)
        .eq('pub_id', pubId)
        .single();

      if (!promo || promo.status !== 'active') return json({ error: 'promotion_not_active' }, 404);
      const nowIso = new Date().toISOString();
      if ((promo.start_date && promo.start_date > nowIso) || (promo.end_date && promo.end_date < nowIso)) {
        return json({ error: 'promotion_not_active' }, 400);
      }

      const { data: level } = await supabase.rpc('get_user_level', {
        p_user_id: userId,
        p_pub_id: pubId,
      });
      if (promo.min_level) {
        const [{ data: userRank }, { data: minRank }] = await Promise.all([
          supabase.rpc('level_rank', { p_level: level ?? 'chapa' }),
          supabase.rpc('level_rank', { p_level: promo.min_level }),
        ]);
        if ((userRank ?? 0) < (minRank ?? 0)) {
          return json({ error: 'level_too_low', required_level: promo.min_level }, 403);
        }
      }

      const { data: resolved } = await supabase.rpc('resolve_level_price', {
        p_level_prices: promo.level_prices,
        p_base_price: promo.points_cost ?? 0,
        p_level: level ?? 'chapa',
      });
      const cost = typeof resolved === 'number' ? resolved : promo.points_cost ?? 0;

      const balance = await getBalance();
      if (balance < cost) {
        return json({ error: 'insufficient_points', balance, cost }, 400);
      }

      const newBalance = balance - cost;
      await supabase
        .from('user_pub_points')
        .update({ points: newBalance, updated_at: new Date().toISOString() })
        .eq('user_id', userId)
        .eq('pub_id', pubId);

      const { data: tx, error: txError } = await supabase
        .from('brewpay_transactions')
        .insert({
          user_id: userId,
          pub_id: pubId,
          promotion_id: promo.id,
          points_earned: -cost,
          transaction_code: txCode(),
          qr_data: token,
          status: 'validated',
          validation_method: 'qr',
          validated_by: user.id,
          validated_at: new Date().toISOString(),
        })
        .select('id')
        .single();
      if (txError) throw txError;

      await notify('Promoción canjeada', `Has canjeado "${promo.name}" por ${cost} puntos`, {
        kind: 'qr_redeem',
        promotion_id: promo.id,
        transaction_id: tx.id,
      });

      await rotateToken();
      return json({ success: true, action, cost, new_balance: newBalance, token_rotated: true });
    }

    // ── Canjear vale de premio de sorteo ──────────────────────────────
    if (action === 'redeem_voucher') {
      const { data: voucher } = await supabase
        .from('raffle_vouchers')
        .select('id, serial_number, prize, status, user_id')
        .eq('id', voucher_id)
        .eq('pub_id', pubId)
        .single();

      if (!voucher || voucher.status !== 'active' || voucher.user_id !== userId) {
        return json({ error: 'voucher_not_redeemable' }, 400);
      }

      const { error: vErr } = await supabase
        .from('raffle_vouchers')
        .update({
          status: 'redeemed',
          redeemed_at: new Date().toISOString(),
          redeemed_by: user.id,
        })
        .eq('id', voucher.id);
      if (vErr) throw vErr;

      await notify('Premio canjeado 🏆', `Has canjeado tu vale de premio${voucher.prize ? `: ${voucher.prize}` : ''}`, {
        kind: 'voucher_redeemed',
        voucher_id: voucher.id,
      });

      await rotateToken();
      return json({ success: true, action, voucher: voucher.serial_number, token_rotated: true });
    }

    return json({ error: 'unknown_action' }, 400);
  } catch (error) {
    console.error('waiter-member-charge error:', error);
    return json({ error: error instanceof Error ? error.message : 'charge_failed' }, 500);
  }
});
