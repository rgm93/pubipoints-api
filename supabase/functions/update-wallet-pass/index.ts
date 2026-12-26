import { serve } from 'https://deno.land/std@0.168.0/http/server.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

const j = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });

async function computeSerialNumber(userId: string, pubId: string) {
  const data = new TextEncoder().encode(userId + ':' + pubId);
  const buf = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(buf))
    .map(b => b.toString(16).padStart(2, '0'))
    .join('')
    .slice(0, 32);
}

async function computePassAuthToken(secret: string, serial: string) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(serial));
  return Array.from(new Uint8Array(sig))
    .map(b => b.toString(16).padStart(2, '0'))
    .join('')
    .slice(0, 32);
}

async function updateGoogleWalletPass(
  svcUrl: string,
  svcToken: string,
  userId: string,
  pubId: string,
) {
  try {
    const res = await fetch(svcUrl + '/update-google-pass', {
      method: 'POST',
      headers: { 'Authorization': 'Bearer ' + svcToken, 'Content-Type': 'application/json' },
      body: JSON.stringify({ user_id: userId, pub_id: pubId }),
    });
    if (!res.ok) {
      console.warn('[wallet] update-google-pass failed:', res.status);
    }
  } catch (error) {
    // Google Wallet es opcional: un pass no añadido o una configuración
    // incompleta del servicio no debe impedir la actualización Apple.
    console.warn('[wallet] update-google-pass unreachable:', error);
  }
}

async function getCurrentPoints(supabase: any, userId: string, pubId: string, fallback: number) {
  const { data, error } = await supabase
    .from('user_pub_points')
    .select('points')
    .eq('user_id', userId)
    .eq('pub_id', pubId)
    .maybeSingle();
  if (error) {
    console.warn('[wallet] current points lookup failed:', error.message);
    return fallback;
  }
  return data?.points ?? fallback;
}

// El nivel del pass representa los puntos ganados históricamente, no el saldo
// disponible; por eso no debe bajar al canjear puntos.
async function getLevelPoints(supabase: any, userId: string, pubId: string, fallback: number) {
  const { data, error } = await supabase
    .from('brewpay_transactions')
    .select('points_earned, status')
    .eq('user_id', userId)
    .eq('pub_id', pubId)
    .gt('points_earned', 0)
    .eq('status', 'validated');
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

// Regenerate the .pkpass with the new balance, store it, and ask the wallet
// service to push an update so installed passes refresh without re-adding.
// Called by the user_pub_points trigger on every balance change.
async function updateWalletPass(
  supabase: any,
  userId: string,
  pubId: string,
  fallbackPoints: number,
) {
  const svcUrl = (Deno.env.get('WALLET_PASS_SERVICE_URL') ?? '').replace(/\/$/, '');
  const svcToken = Deno.env.get('WALLET_PASS_SERVICE_TOKEN') ?? '';
  const wsSvcUrl = Deno.env.get('WALLET_WEB_SERVICE_URL') ?? '';
  const authSecret = Deno.env.get('WALLET_PASS_AUTH_SECRET') ?? '';
  const passTypeId = Deno.env.get('APPLE_PASS_TYPE_IDENTIFIER') ?? '';
  const appUrl = (Deno.env.get('PUBLIC_APP_URL') ?? 'https://app.pubify.es').replace(/\/$/, '');
  if (!svcUrl || !svcToken) {
    console.warn('[wallet] service not configured, skipping');
    return;
  }

  // Google Wallet se actualiza leyendo el saldo actual en el servicio. Si el
  // usuario aún no ha añadido el pass o Google no está configurado, el servicio
  // lo resuelve sin error y esta llamada nunca interrumpe el flujo Apple.
  await updateGoogleWalletPass(svcUrl, svcToken, userId, pubId);

  const { data: pub } = await supabase.from('pubs').select('*').eq('id', pubId).single();
  if (!pub) {
    console.warn('[wallet] pub not found:', pubId);
    return;
  }
  const { data: profile } = await supabase
    .from('profiles')
    .select('email')
    .eq('id', userId)
    .single();

  const serial = await computeSerialNumber(userId, pubId);
  const authToken =
    wsSvcUrl && authSecret ? await computePassAuthToken(authSecret, serial) : undefined;
  // El payload del trigger puede quedar obsoleto si dos cambios de puntos se
  // solapan. Releer el saldo justo antes de generar reduce regeneraciones
  // stale; la ordenación estricta requeriría un versionado/cola aparte.
  const currentPoints = await getCurrentPoints(supabase, userId, pubId, fallbackPoints);
  const levelPoints = await getLevelPoints(supabase, userId, pubId, currentPoints);

  const passRes = await fetch(svcUrl + '/generate-pass', {
    method: 'POST',
    headers: { 'Authorization': 'Bearer ' + svcToken, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      user: { id: userId, email: profile?.email ?? '' },
      pub: { ...pub, logo_url: pub.logo_url || null },
      points: currentPoints,
      level_points: levelPoints,
      deepLink: 'pubify://pub/' + pubId,
      webUrl: appUrl + '/pub/' + pubId,
      ...(wsSvcUrl ? { webServiceURL: wsSvcUrl } : {}),
      ...(authToken ? { authenticationToken: authToken } : {}),
    }),
  });
  if (!passRes.ok) {
    console.warn('[wallet] generate-pass failed:', passRes.status);
    return;
  }

  await supabase.storage
    .from('wallet-passes')
    .upload(userId + '/' + pubId + '.pkpass', await passRes.arrayBuffer(), {
      contentType: 'application/vnd.apple.pkpass',
      upsert: true,
    });

  await supabase
    .from('wallet_serials')
    .upsert(
      { serial_number: serial, user_id: userId, pub_id: pubId, user_email: profile?.email ?? '' },
      { onConflict: 'serial_number' },
    );

  if (passTypeId) {
    const pushRes = await fetch(svcUrl + '/push-update', {
      method: 'POST',
      headers: { 'Authorization': 'Bearer ' + svcToken, 'Content-Type': 'application/json' },
      body: JSON.stringify({ serial_number: serial, pass_type_id: passTypeId }),
    });
    if (!pushRes.ok) console.warn('[wallet] push-update failed:', pushRes.status);
  }
  console.log('[wallet] Pass updated for', userId, 'points:', currentPoints);
}

serve(async req => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    // Only the DB trigger may invoke this — it authenticates with a shared
    // secret (vault → x-trigger-secret header), not a user JWT.
    const triggerSecret = Deno.env.get('WALLET_TRIGGER_SECRET') ?? '';
    if (!triggerSecret || req.headers.get('x-trigger-secret') !== triggerSecret) {
      return j({ error: 'Unauthorized' }, 401);
    }

    const { user_id, pub_id, points, all_members } = await req.json();
    if (!pub_id) {
      return j({ error: 'pub_id is required' }, 400);
    }

    const supabase = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '',
    );

    // Modo fan-out: contenido del pub cambió (eventos, promos, sorteos) →
    // regenera el pase de cada socio que lo tenga instalado (wallet_serials),
    // para refrescar el mini-tablero trasero.
    if (all_members) {
      const { data: serials } = await supabase
        .from('wallet_serials')
        .select('user_id')
        .eq('pub_id', pub_id);
      const users = [...new Set((serials || []).map((s: { user_id: string }) => s.user_id))];
      // Fan-out en segundo plano: el trigger pg_net caduca a los 5s, así que
      // respondemos ya y la regeneración continúa con waitUntil.
      const fanOut = (async () => {
        for (const uid of users) {
          try {
            await updateWalletPass(supabase, uid, pub_id, 0);
          } catch (err) {
            console.warn('[wallet] fan-out failed for', uid, err);
          }
        }
      })();
      if (typeof EdgeRuntime !== 'undefined' && EdgeRuntime.waitUntil) {
        EdgeRuntime.waitUntil(fanOut);
      } else {
        await fanOut;
      }
      return j({ success: true, queued: users.length });
    }

    if (!user_id || points === undefined || points === null) {
      return j({ error: 'user_id, pub_id and points are required' }, 400);
    }

    await updateWalletPass(supabase, user_id, pub_id, points);
    return j({ success: true });
  } catch (error: unknown) {
    const errorMessage = error instanceof Error ? error.message : 'Unknown error';
    console.error('[wallet] update error:', error);
    return j({ error: errorMessage }, 500);
  }
});
