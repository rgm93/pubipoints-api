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
async function serial(uid: string, pid: string) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${uid}:${pid}`));
  return Array.from(new Uint8Array(buf))
    .map(b => b.toString(16).padStart(2, '0'))
    .join('')
    .slice(0, 32);
}
async function hmac(secret: string, data: string) {
  const k = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const s = await crypto.subtle.sign('HMAC', k, new TextEncoder().encode(data));
  return Array.from(new Uint8Array(s))
    .map(b => b.toString(16).padStart(2, '0'))
    .join('')
    .slice(0, 32);
}

// El nivel del pass representa los puntos ganados históricamente, no el saldo
// disponible; por eso no debe bajar al canjear puntos.
async function getLevelPoints(sb: any, userId: string, pubId: string, fallback: number) {
  const { data, error } = await sb
    .from('brewpay_transactions')
    .select('points_earned, status')
    .eq('user_id', userId)
    .eq('pub_id', pubId)
    .gt('points_earned', 0)
    .not('status', 'eq', 'revoked');
  if (error) {
    console.warn('[wallet] level points lookup failed:', error.message);
    return fallback;
  }
  return (
    data?.reduce(
      (sum: number, transaction: any) => sum + Number(transaction.points_earned || 0),
      0,
    ) || 0
  );
}
serve(async req => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: cors });
  try {
    const auth = req.headers.get('Authorization');
    if (!auth) return j({ success: false, error: 'No auth' }, 401);
    const sb = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '',
    );
    const {
      data: { user },
      error: ae,
    } = await sb.auth.getUser(auth.replace('Bearer ', ''));
    if (ae || !user) return j({ success: false, error: 'Unauthorized' }, 401);
    const { pub_id, platform = 'apple', force_refresh = false } = await req.json();
    if (!pub_id) return j({ success: false, error: 'Missing pub_id' }, 400);
    const svcUrl = (Deno.env.get('WALLET_PASS_SERVICE_URL') ?? '').replace(/\/$/, '');
    const svcToken = Deno.env.get('WALLET_PASS_SERVICE_TOKEN') ?? '';
    const wsSvcUrl = Deno.env.get('WALLET_WEB_SERVICE_URL') ?? '';
    const authSecret = Deno.env.get('WALLET_PASS_AUTH_SECRET') ?? '';
    const appUrl = (Deno.env.get('PUBLIC_APP_URL') ?? 'https://app.pubify.es').replace(/\/$/, '');
    if (!svcUrl || !svcToken) return j({ success: false, error: 'Wallet service not configured' });
    const { data: pub } = await sb.from('pubs').select('*').eq('id', pub_id).single();
    if (!pub) return j({ success: false, error: 'Pub not found' });
    const { data: profile } = await sb.from('profiles').select('email').eq('id', user.id).single();
    const { data: pts } = await sb
      .from('user_pub_points')
      .select('points')
      .eq('user_id', user.id)
      .eq('pub_id', pub_id)
      .maybeSingle();
    const points = pts?.points ?? 0;
    const levelPoints = await getLevelPoints(sb, user.id, pub_id, points);
    const storagePath = `${user.id}/${pub_id}.pkpass`;
    if (platform === 'google') {
      const r = await fetch(svcUrl + '/generate-google-pass', {
        method: 'POST',
        headers: { 'Authorization': 'Bearer ' + svcToken, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          user: { id: user.id, email: profile?.email ?? '' },
          pub,
          points,
          level_points: levelPoints,
          deepLink: 'pubify://pub/' + pub_id,
          webUrl: appUrl + '/pub/' + pub_id,
        }),
      });
      if (!r.ok) {
        const e = await r.text();
        console.error('[wallet] google-pass failed:', r.status, e);
        return j({ success: false, error: 'Google pass service error: ' + r.status + ' ' + e });
      }
      const d = await r.json();
      return j(d);
    }
    if (!force_refresh) {
      const { data: lst } = await sb.storage
        .from('wallet-passes')
        .list(user.id, { search: pub_id + '.pkpass' });
      if (lst && lst.length > 0) {
        const { data: sd } = await sb.storage
          .from('wallet-passes')
          .createSignedUrl(storagePath, 3600);
        if (sd?.signedUrl) return j({ success: true, url: sd.signedUrl, cached: true });
      }
    }
    const sn = await serial(user.id, pub_id);
    const at = wsSvcUrl && authSecret ? await hmac(authSecret, sn) : undefined;
    console.log('[wallet] token prefix:', svcToken.slice(0, 10), 'len:', svcToken.length);
    let prRes: Response;
    try {
      prRes = await fetch(svcUrl + '/generate-pass', {
        method: 'POST',
        headers: { 'Authorization': 'Bearer ' + svcToken, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          user: { id: user.id, email: profile?.email ?? '' },
          pub,
          points,
          level_points: levelPoints,
          deepLink: 'pubify://pub/' + pub_id,
          webUrl: appUrl + '/pub/' + pub_id,
          ...(wsSvcUrl ? { webServiceURL: wsSvcUrl } : {}),
          ...(at ? { authenticationToken: at } : {}),
        }),
      });
    } catch (fe: any) {
      console.error('[wallet] fetch error:', fe.message);
      return j({ success: false, error: 'Cannot reach wallet service: ' + fe.message });
    }
    if (!prRes.ok) {
      const e = await prRes.text();
      console.error('[wallet] generate-pass failed:', prRes.status, e);
      return j({ success: false, error: 'Pass service error ' + prRes.status + ': ' + e });
    }
    const buf = await prRes.arrayBuffer();
    const { error: upErr } = await sb.storage
      .from('wallet-passes')
      .upload(storagePath, buf, { contentType: 'application/vnd.apple.pkpass', upsert: true });
    if (upErr) {
      console.error('[wallet] upload error:', upErr.message);
      return j({ success: false, error: 'Storage upload failed: ' + upErr.message });
    }
    await sb
      .from('wallet_serials')
      .upsert(
        { serial_number: sn, user_id: user.id, pub_id, user_email: profile?.email ?? '' },
        { onConflict: 'serial_number' },
      );
    const { data: sd } = await sb.storage.from('wallet-passes').createSignedUrl(storagePath, 3600);
    return j({ success: true, url: sd?.signedUrl ?? '', cached: false });
  } catch (e: any) {
    console.error('[generate-wallet-pass] error:', e);
    return j({ success: false, error: e.message || 'Internal error' });
  }
});
