import { serve } from 'https://deno.land/std@0.168.0/http/server.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

// El camarero escanea el QR del socio: pubify://member/{pub_id}/{token}
// Devuelve socio, nivel, puntos y el catálogo canjeable del pub.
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

    const { qr_payload } = await req.json();
    if (typeof qr_payload !== 'string') throw new Error('qr_payload required');

    const memberMatch = /^pubify:\/\/member\/([0-9a-f-]{36})\/([0-9a-f]{32})$/i.exec(qr_payload.trim());
    const voucherMatch = /^pubify:\/\/voucher\/(PV-[0-9A-F]{12})$/i.exec(qr_payload.trim());
    if (!memberMatch && !voucherMatch) {
      return new Response(JSON.stringify({ error: 'qr_invalid' }), {
        status: 400,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    // El camarero solo puede escanear socios de SU pub.
    const { data: waiterProfile } = await supabase
      .from('profiles')
      .select('pub_id, role')
      .eq('id', user.id)
      .single();

    // ── Vale de premio ──
    if (voucherMatch) {
      const serial = voucherMatch[1].toUpperCase();
      const { data: voucher } = await supabase
        .from('raffle_vouchers')
        .select('id, serial_number, prize, status, user_id, pub_id')
        .eq('serial_number', serial)
        .maybeSingle();

      if (!voucher || !waiterProfile || !['waiter', 'owner'].includes(waiterProfile.role) || waiterProfile.pub_id !== voucher.pub_id) {
        return new Response(JSON.stringify({ error: 'waiter_pub_mismatch' }), {
          status: 403,
          headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        });
      }

      const { data: owner } = await supabase
        .from('profiles')
        .select('id, first_name, last_name, email')
        .eq('id', voucher.user_id)
        .single();

      return new Response(
        JSON.stringify({
          voucher,
          member: {
            id: voucher.user_id,
            name: [owner?.first_name, owner?.last_name].filter(Boolean).join(' ') || owner?.email || 'Socio',
          },
        }),
        { headers: { ...corsHeaders, 'Content-Type': 'application/json' } },
      );
    }

    const [, pubId, token] = memberMatch!;

    if (!waiterProfile || !['waiter', 'owner'].includes(waiterProfile.role) || waiterProfile.pub_id !== pubId) {
      return new Response(JSON.stringify({ error: 'waiter_pub_mismatch' }), {
        status: 403,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    // El QR de socio solo valida consumiciones si el pub activó el modo QR
    // (validation_mode 'qr' o 'both').
    const { data: pubRow } = await supabase
      .from('pubs')
      .select('validation_mode')
      .eq('id', pubId)
      .single();
    if (!['qr', 'both'].includes(pubRow?.validation_mode ?? '')) {
      return new Response(JSON.stringify({ error: 'qr_mode_disabled' }), {
        status: 403,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    const { data: memberToken } = await supabase
      .from('member_qr_tokens')
      .select('user_id')
      .eq('pub_id', pubId)
      .eq('token', token)
      .maybeSingle();

    if (!memberToken) {
      return new Response(JSON.stringify({ error: 'token_invalid_or_rotated' }), {
        status: 404,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    const userId = memberToken.user_id;

    const [{ data: profile }, { data: pointsRow }, { data: level }, { data: products }, { data: promotions }, { data: vouchers }, { data: pub }] =
      await Promise.all([
        supabase.from('profiles').select('id, first_name, last_name, email').eq('id', userId).single(),
        supabase.from('user_pub_points').select('points').eq('user_id', userId).eq('pub_id', pubId).maybeSingle(),
        supabase.rpc('get_user_level', { p_user_id: userId, p_pub_id: pubId }),
        supabase.from('products').select('id, name, description, category, points_cost, points_earned, points_earned_override, min_level, level_prices, is_available').eq('pub_id', pubId).eq('is_available', true),
        supabase.from('promotions').select('id, name, description, points_cost, min_level, level_prices, status, start_date, end_date').eq('pub_id', pubId).eq('status', 'active'),
        supabase.from('raffle_vouchers').select('id, serial_number, prize, status').eq('user_id', userId).eq('pub_id', pubId).eq('status', 'active'),
        supabase.from('pubs').select('id, name').eq('id', pubId).single(),
      ]);

    // Filtra promos en ventana vigente.
    const nowIso = new Date().toISOString();
    const livePromos = (promotions || []).filter(
      (p: any) => (!p.start_date || p.start_date <= nowIso) && (!p.end_date || p.end_date >= nowIso),
    );

    return new Response(
      JSON.stringify({
        member: {
          id: userId,
          name: [profile?.first_name, profile?.last_name].filter(Boolean).join(' ') || profile?.email || 'Socio',
        },
        pub,
        level: level ?? 'chapa',
        points: pointsRow?.points ?? 0,
        products: products || [],
        promotions: livePromos,
        vouchers: vouchers || [],
      }),
      { headers: { ...corsHeaders, 'Content-Type': 'application/json' } },
    );
  } catch (error) {
    console.error('scan-member-qr error:', error);
    return new Response(JSON.stringify({ error: error instanceof Error ? error.message : 'scan_failed' }), {
      status: 500,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }
});
