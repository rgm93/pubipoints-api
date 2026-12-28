import { serve } from 'https://deno.land/std@0.168.0/http/server.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};
const j = (b: unknown, s = 200) =>
  new Response(JSON.stringify(b), {
    status: s,
    headers: { ...cors, 'Content-Type': 'application/json' },
  });

// Entrega el .pkpass del vale de premio al usuario que lo ganó.
// El vale se genera siempre fresco en el wallet service (refleja voided),
// se cachea en storage y se devuelve una signed URL para addPass.
serve(async req => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: cors });
  try {
    const auth = req.headers.get('Authorization') ?? '';
    if (!auth) return j({ success: false, error: 'Unauthorized' }, 401);

    const sb = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '',
    );
    const {
      data: { user },
      error: ae,
    } = await sb.auth.getUser(auth.replace('Bearer ', ''));
    if (ae || !user) return j({ success: false, error: 'Unauthorized' }, 401);

    const { serial_number, platform = 'apple' } = await req.json();
    if (!serial_number) return j({ success: false, error: 'Missing serial_number' }, 400);

    const { data: voucher } = await sb
      .from('raffle_vouchers')
      .select('serial_number, user_id, status')
      .eq('serial_number', serial_number)
      .maybeSingle();
    if (!voucher) return j({ success: false, error: 'voucher_not_found' }, 404);
    if (voucher.user_id !== user.id) {
      return j({ success: false, error: 'not_your_voucher' }, 403);
    }

    const svcUrl = (Deno.env.get('WALLET_PASS_SERVICE_URL') ?? '').replace(/\/$/, '');
    const svcToken = Deno.env.get('WALLET_PASS_SERVICE_TOKEN') ?? '';
    if (!svcUrl || !svcToken) {
      return j({ success: false, error: 'Wallet service not configured' });
    }

    // Android: URL de guardado de Google Wallet (el objeto se genera al
    // vuelo con el estado del vale — EXPIRED si ya está canjeado).
    if (platform === 'google') {
      const r = await fetch(svcUrl + '/voucher-google-pass', {
        method: 'POST',
        headers: {
          'Authorization': 'Bearer ' + svcToken,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ serial_number: voucher.serial_number }),
      });
      if (!r.ok) {
        const e = await r.text();
        console.error('[voucher] google-pass failed:', r.status, e);
        return j({ success: false, error: 'Pass service error ' + r.status }, 502);
      }
      return j(await r.json());
    }

    const storagePath = `${user.id}/voucher-${voucher.serial_number}.pkpass`;
    if (voucher.status === 'active') {
      const { data: lst } = await sb.storage
        .from('wallet-passes')
        .list(user.id, { search: `voucher-${voucher.serial_number}.pkpass` });
      if (lst && lst.length > 0) {
        const { data: sd } = await sb.storage
          .from('wallet-passes')
          .createSignedUrl(storagePath, 3600);
        if (sd?.signedUrl) return j({ success: true, url: sd.signedUrl, cached: true });
      }
    }

    const prRes = await fetch(svcUrl + '/voucher-pass', {
      method: 'POST',
      headers: {
        'Authorization': 'Bearer ' + svcToken,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ serial_number: voucher.serial_number }),
    });
    if (!prRes.ok) {
      const e = await prRes.text();
      console.error('[voucher] service error:', prRes.status, e);
      return j({ success: false, error: 'Pass service error ' + prRes.status }, 502);
    }

    const buf = await prRes.arrayBuffer();
    const { error: upErr } = await sb.storage
      .from('wallet-passes')
      .upload(storagePath, buf, {
        contentType: 'application/vnd.apple.pkpass',
        upsert: true,
      });
    if (upErr) {
      return j({ success: false, error: 'Storage upload failed: ' + upErr.message }, 500);
    }

    const { data: sd } = await sb.storage
      .from('wallet-passes')
      .createSignedUrl(storagePath, 3600);
    if (!sd?.signedUrl) return j({ success: false, error: 'Could not sign pass URL' }, 500);
    return j({ success: true, url: sd.signedUrl });
  } catch (e) {
    const msg = e instanceof Error ? e.message : 'Unknown error';
    console.error('[voucher] error:', e);
    return j({ success: false, error: msg }, 500);
  }
});
