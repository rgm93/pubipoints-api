// @ts-nocheck
import { serve } from 'https://deno.land/std@0.168.0/http/server.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

// Haversine formula to calculate distance between two coordinates
function calculateDistance(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371e3; // Earth's radius in meters
  const φ1 = (lat1 * Math.PI) / 180;
  const φ2 = (lat2 * Math.PI) / 180;
  const Δφ = ((lat2 - lat1) * Math.PI) / 180;
  const Δλ = ((lon2 - lon1) * Math.PI) / 180;

  const a =
    Math.sin(Δφ / 2) * Math.sin(Δφ / 2) +
    Math.cos(φ1) * Math.cos(φ2) * Math.sin(Δλ / 2) * Math.sin(Δλ / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));

  return R * c;
}

// >999m renders as "1km", "1,1km" (es) or "1.1km" (en); below that, meters.
function formatDistance(meters: number, locale: 'es' | 'en'): string {
  if (meters > 999) {
    const trimmed = (meters / 1000).toFixed(1).replace(/\.0$/, '');
    return `${locale === 'es' ? trimmed.replace('.', ',') : trimmed}km`;
  }
  return `${Math.round(meters)}m`;
}

async function computeSerialNumber(userId: string, pubId: string): Promise<string> {
  const data = new TextEncoder().encode(`${userId}:${pubId}`);
  const buf = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(buf))
    .map(b => b.toString(16).padStart(2, '0'))
    .join('')
    .slice(0, 32);
}

async function computePassAuthToken(secret: string, serial: string): Promise<string> {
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

// deno-lint-ignore no-explicit-any
async function updateWalletPass(supabase: any, userId: string, pubId: string, points: number) {
  const svcUrl = (Deno.env.get('WALLET_PASS_SERVICE_URL') ?? '').replace(/\/$/, '');
  const svcToken = Deno.env.get('WALLET_PASS_SERVICE_TOKEN') ?? '';
  const wsSvcUrl = Deno.env.get('WALLET_WEB_SERVICE_URL') ?? '';
  const authSecret = Deno.env.get('WALLET_PASS_AUTH_SECRET') ?? '';
  const passTypeId = Deno.env.get('APPLE_PASS_TYPE_IDENTIFIER') ?? '';
  const appUrl = (Deno.env.get('PUBLIC_APP_URL') ?? 'https://app.pubify.es').replace(/\/$/, '');
  if (!svcUrl || !svcToken) return;

  const { data: pub } = await supabase.from('pubs').select('*').eq('id', pubId).single();
  if (!pub) return;
  const { data: profile } = await supabase
    .from('profiles')
    .select('email')
    .eq('id', userId)
    .single();
  const serial = await computeSerialNumber(userId, pubId);
  const authToken =
    wsSvcUrl && authSecret ? await computePassAuthToken(authSecret, serial) : undefined;

  const passRes = await fetch(`${svcUrl}/generate-pass`, {
    method: 'POST',
    headers: { 'Authorization': `Bearer ${svcToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      user: { id: userId, email: profile?.email ?? '' },
      pub: { ...pub, logo_url: pub.logo_url || null },
      points,
      deepLink: `pubify://pub/${pubId}`,
      webUrl: `${appUrl}/pub/${pubId}`,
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
    .upload(`${userId}/${pubId}.pkpass`, await passRes.arrayBuffer(), {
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
    await fetch(`${svcUrl}/push-update`, {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${svcToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ serial_number: serial, pass_type_id: passTypeId }),
    });
  }
  console.log('[wallet] Pass updated for', userId, 'points:', points);
}

const errResponse = (message: string, errorText?: string) =>
  new Response(JSON.stringify({ success: false, error: errorText ?? message, message }), {
    status: 200,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });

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

    const { transactionCode, nfcTagId, userLatitude, userLongitude } = await req.json();
    const rawPhysicalTagId = String(nfcTagId ?? '')
      .trim()
      .toUpperCase()
      .replace(/[:\s\-]/g, '');
    const normalizedPhysicalTagId =
      rawPhysicalTagId.length % 2 !== 0 ? '0' + rawPhysicalTagId : rawPhysicalTagId;

    console.log('Validating NFC transaction:', {
      transactionCode,
      physicalTagId: normalizedPhysicalTagId,
    });

    // Get the user ID from the auth header
    const authHeader = req.headers.get('Authorization');
    if (!authHeader) {
      return errResponse('No authorization header', 'No authorization header');
    }

    const token = authHeader.replace('Bearer ', '');
    const {
      data: { user },
      error: authError,
    } = await supabase.auth.getUser(token);

    if (authError || !user) {
      console.error('Auth error:', authError);
      return errResponse('Unauthorized', 'Unauthorized');
    }

    const userId = user.id;
    console.log('User ID:', userId);

    // 1. Get NFC tag UUID first (needed for cooldown and all DB writes)
    const { data: nfcTags, error: tagError } = await supabase
      .from('nfc_tags')
      .select(
        '*, pubs(validation_mode, latitude, longitude, location_radius_meters, cooldown_minutes)',
      )
      .eq('is_active', true);

    const nfcTag =
      nfcTags?.find(
        (item: { id?: string; tag_id?: string | null }) =>
          (() => {
            const s = String(item.tag_id ?? '')
              .trim()
              .toUpperCase()
              .replace(/[:\s\-]/g, '');
            return s.length % 2 !== 0 ? '0' + s : s;
          })() === normalizedPhysicalTagId,
      ) ?? null;

    if (tagError || !nfcTag) {
      console.error('NFC tag not found for physical ID:', normalizedPhysicalTagId, tagError);
      return errResponse('NFC tag not found or inactive', 'NFC tag not found or inactive');
    }

    // nfcTagUUID is the actual uuid PK of nfc_tags row
    const nfcTagUUID: string = nfcTag.id;
    console.log('Resolved NFC tag UUID:', nfcTagUUID);

    // Verify that the pub supports NFC validation
    if (!['nfc', 'both'].includes(nfcTag.pubs.validation_mode)) {
      console.log('Pub does not support NFC validation');
      return errResponse(
        'This pub does not support NFC validation. Please use manual validation.',
        'This pub does not support NFC validation. Please use manual validation.',
      );
    }

    // 2. Verify the pub-specific cooldown (using UUID FK).
    // Add 30 seconds to avoid client/server clock differences.
    const cooldownMinutes = Math.max(0, Number(nfcTag.pubs?.cooldown_minutes ?? 10));
    const cooldownMilliseconds = cooldownMinutes * 60 * 1000;
    const { data: recentValidation } =
      cooldownMinutes > 0
        ? await supabase
            .from('nfc_validations')
            .select('validated_at')
            .eq('user_id', userId)
            .eq('nfc_tag_id', nfcTagUUID)
            .gt('validated_at', new Date(Date.now() - cooldownMilliseconds - 30000).toISOString())
            .maybeSingle()
        : { data: null };

    if (recentValidation) {
      const timeRemaining = Math.max(
        0,
        Math.ceil(
          (new Date(recentValidation.validated_at).getTime() + cooldownMilliseconds - Date.now()) /
            60000,
        ),
      );
      console.log('Cooldown active, time remaining:', timeRemaining);
      // error text uses English so web-app's pattern match /wait (\d+) minutes/ still works
      return new Response(
        JSON.stringify({
          success: false,
          error: `Cooldown active. Please wait ${timeRemaining} minutes before validating again.`,
          message: `Cooldown activo. Por favor espera ${timeRemaining} minutos.`,
          cooldown_minutes: cooldownMinutes,
          time_remaining_minutes: timeRemaining,
        }),
        { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } },
      );
    }

    // 3. Verify user location. The pub's coordinates gate the general area;
    // when the tag also carries its own coordinates the user must be inside
    // ITS radius too — a tag carried away from its registered spot fails
    // even while the user stands inside the pub's zone.
    let distanceFromTag: number | null = null;
    const locationChecks = [
      {
        lat: nfcTag.pubs?.latitude ?? null,
        lng: nfcTag.pubs?.longitude ?? null,
        radius: nfcTag.pubs?.location_radius_meters ?? nfcTag.location_radius_meters ?? 100,
      },
      {
        lat: nfcTag.latitude ?? null,
        lng: nfcTag.longitude ?? null,
        radius: nfcTag.location_radius_meters ?? 100,
      },
    ].filter(c => c.lat !== null && c.lng !== null);

    if (userLatitude && userLongitude) {
      for (const check of locationChecks) {
        const d = calculateDistance(userLatitude, userLongitude, check.lat!, check.lng!);
        distanceFromTag = d;
        console.log('Location check:', { d, max: check.radius, lat: check.lat, lng: check.lng });
        if (d > check.radius) {
          return errResponse(
            `Estás demasiado lejos del punto de validación. Distancia: ${formatDistance(d, 'es')} (máximo: ${formatDistance(check.radius, 'es')})`,
            `You are too far from the validation point. Distance: ${formatDistance(d, 'en')} (max: ${formatDistance(check.radius, 'en')})`,
          );
        }
      }
    }

    // 4. Validate the transaction
    const { data: transaction, error: txError } = await supabase
      .from('brewpay_transactions')
      .select('*, profiles!brewpay_transactions_user_id_fkey(id, email), products(id, name)')
      .eq('transaction_code', transactionCode)
      .eq('status', 'pending')
      .single();

    if (txError || !transaction) {
      console.error('Transaction not found:', txError);
      return errResponse(
        'Transaction not found or already validated',
        'Transaction not found or already validated',
      );
    }

    // Check if transaction is expired
    if (new Date(transaction.expires_at) < new Date()) {
      console.log('Transaction expired');
      await supabase
        .from('brewpay_transactions')
        .update({ status: 'expired' })
        .eq('id', transaction.id);

      return errResponse('Transaction expired', 'Transaction expired');
    }

    // Verify that the transaction belongs to the same pub as the NFC tag
    if (transaction.pub_id !== nfcTag.pub_id) {
      console.log('Transaction does not belong to this pub');
      return errResponse(
        'Transaction does not belong to this pub',
        'Transaction does not belong to this pub',
      );
    }

    const isPointsPayment = transaction.points_earned < 0;
    const pointsAmount = transaction.points_earned;
    const pubId = transaction.pub_id;
    let finalPoints = 0;
    let amountToCharge = Math.abs(pointsAmount);
    let levelAdjusted = false;

    console.log('Transaction details:', { isPointsPayment, pointsAmount, pubId });

    // 5. Update points (skipped for free birthday gifts — points_earned = 0)
    if (pointsAmount === 0) {
      console.log('Zero-points transaction (birthday gift) — no points update');
    } else if (isPointsPayment) {

    // ── Anti-fraude: el importe de un pago con puntos lo resuelve el servidor ──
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
            return errResponse('level_too_low', `Requiere nivel ${item.min_level}`);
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

      const { data: currentPoints } = await supabase
        .from('user_pub_points')
        .select('points')
        .eq('user_id', userId)
        .eq('pub_id', pubId)
        .single();

      if (!currentPoints || currentPoints.points < amountToCharge) {
        console.log('Insufficient points');
        return errResponse('Insufficient points', 'Insufficient points');
      }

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

      const { data: currentPoints } = await supabase
        .from('user_pub_points')
        .select('points')
        .eq('user_id', userId)
        .eq('pub_id', pubId)
        .maybeSingle();

      const newTotalPoints = (currentPoints?.points || 0) + pointsAmount;

      const { error: pointsError } = await supabase.from('user_pub_points').upsert(
        {
          user_id: userId,
          pub_id: pubId,
          points: newTotalPoints,
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'user_id,pub_id' },
      );

      if (pointsError) {
        console.error('Error adding points:', pointsError);
        throw pointsError;
      }

      finalPoints = newTotalPoints;
      console.log('Points added successfully, new total:', newTotalPoints);

      // Update totalPointsEarned in profile (only when earning points, not deducting)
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

    // 6. Register NFC validation
    const { data: nfcValidation, error: validationError } = await supabase
      .from('nfc_validations')
      .insert({
        user_id: userId,
        pub_id: pubId,
        nfc_tag_id: nfcTagUUID,
        transaction_id: transaction.id,
        user_latitude: userLatitude,
        user_longitude: userLongitude,
        distance_from_tag_meters: distanceFromTag,
        ...(levelAdjusted ? { points_earned: -amountToCharge } : {}),
        validation_method: 'nfc',
      })
      .select()
      .single();

    if (validationError) {
      console.error('Error creating NFC validation:', validationError);
    }

    // 7. Update transaction
    const { error: updateError } = await supabase
      .from('brewpay_transactions')
      .update({
        status: 'validated',
        validated_by: userId,
        validated_at: new Date().toISOString(),
        validation_method: 'nfc',
        nfc_tag_id: nfcTagUUID,
        nfc_validation_id: nfcValidation?.id,
      })
      .eq('id', transaction.id);

    if (updateError) {
      console.error('Error updating transaction:', updateError);
      throw updateError;
    }

    console.log('Transaction validated successfully via NFC');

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
          redeemed_by: userId,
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

    // 8. Update wallet pass (fire-and-forget) — skipped for 0-point gifts:
    // the balance didn't change and writing 0 would blank the pass.
    if (pointsAmount !== 0) {
      updateWalletPass(supabase, userId, pubId, finalPoints).catch(err =>
        console.warn('[wallet] Non-critical wallet update error:', err?.message),
      );
    }

    return new Response(
      JSON.stringify({
        success: true,
        cooldown_minutes: cooldownMinutes,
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
    console.error('NFC validation error:', error);
    return errResponse(errorMessage, errorMessage);
  }
});
