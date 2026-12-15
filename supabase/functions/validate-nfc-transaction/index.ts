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

    console.log('Validating NFC transaction:', { transactionCode, nfcTagId });

    // Get the user ID from the auth header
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

    const userId = user.id;
    console.log('User ID:', userId);

    // 1. Verify cooldown of 10 minutes for this user at this NFC tag
    const tenMinutesAgo = new Date(Date.now() - 10 * 60 * 1000).toISOString();

    const { data: recentValidation, error: cooldownError } = await supabase
      .from('nfc_validations')
      .select('*')
      .eq('user_id', userId)
      .eq('nfc_tag_id', nfcTagId)
      .gt('validated_at', tenMinutesAgo)
      .maybeSingle();

    if (recentValidation) {
      const msRemaining =
        new Date(recentValidation.validated_at).getTime() + 10 * 60 * 1000 - Date.now();
      const timeRemaining = Math.ceil(msRemaining / 60000);
      console.log('Cooldown active, ms remaining:', msRemaining, 'rounded:', timeRemaining);
      if (msRemaining > 0) {
        return new Response(
          JSON.stringify({
            error: `Cooldown active. Please wait ${timeRemaining} minute${timeRemaining !== 1 ? 's' : ''} before validating again.`,
          }),
          { status: 429, headers: { ...corsHeaders, 'Content-Type': 'application/json' } },
        );
      }
      // msRemaining <= 0: cooldown effectively expired, continue validation
    }

    // 2. Get NFC tag information and verify pub validation mode
    const { data: nfcTag, error: tagError } = await supabase
      .from('nfc_tags')
      .select('*, pubs(validation_mode)')
      .eq('id', nfcTagId)
      .single();

    if (tagError || !nfcTag) {
      console.error('NFC tag not found:', tagError);
      return new Response(JSON.stringify({ error: 'NFC tag not found' }), {
        status: 404,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    // Verify that the pub supports NFC validation
    if (nfcTag.pubs.validation_mode === 'manual') {
      console.log('Pub does not support NFC validation');
      return new Response(
        JSON.stringify({
          error: 'This pub does not support NFC validation. Please use manual validation.',
        }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } },
      );
    }

    // 3. Verify user location (if provided and tag has location)
    let distanceFromTag: number | null = null;
    if (userLatitude && userLongitude && nfcTag.latitude && nfcTag.longitude) {
      distanceFromTag = calculateDistance(
        userLatitude,
        userLongitude,
        nfcTag.latitude,
        nfcTag.longitude,
      );

      const maxDistance = nfcTag.location_radius_meters || 50;
      if (distanceFromTag > maxDistance) {
        console.log('User too far from NFC tag:', distanceFromTag);
        return new Response(
          JSON.stringify({
            error: `You are too far from the NFC tag. Distance: ${Math.round(distanceFromTag)}m`,
          }),
          { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } },
        );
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
      return new Response(JSON.stringify({ error: 'Transaction not found or already validated' }), {
        status: 404,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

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

    // Verify that the transaction belongs to the same pub as the NFC tag
    if (transaction.pub_id !== nfcTag.pub_id) {
      console.log('Transaction does not belong to this pub');
      return new Response(JSON.stringify({ error: 'Transaction does not belong to this pub' }), {
        status: 400,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    const isPointsPayment = transaction.points_earned < 0;
    const pointsAmount = transaction.points_earned;
    const pubId = transaction.pub_id;

    console.log('Transaction details:', { isPointsPayment, pointsAmount, pubId });

    // 5. Update points
    if (isPointsPayment) {
      // Deduct points from user
      console.log('Deducting points from user');

      const { data: currentPoints } = await supabase
        .from('user_pub_points')
        .select('points')
        .eq('user_id', userId)
        .eq('pub_id', pubId)
        .single();

      if (!currentPoints || currentPoints.points < Math.abs(pointsAmount)) {
        console.log('Insufficient points');
        return new Response(JSON.stringify({ error: 'Insufficient points' }), {
          status: 400,
          headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        });
      }

      const { error: pointsError } = await supabase
        .from('user_pub_points')
        .update({
          points: currentPoints.points - Math.abs(pointsAmount),
          updated_at: new Date().toISOString(),
        })
        .eq('user_id', userId)
        .eq('pub_id', pubId);

      if (pointsError) {
        console.error('Error deducting points:', pointsError);
        throw pointsError;
      }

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
        nfc_tag_id: nfcTagId,
        transaction_id: transaction.id,
        user_latitude: userLatitude,
        user_longitude: userLongitude,
        distance_from_tag_meters: distanceFromTag,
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
        nfc_tag_id: nfcTagId,
        nfc_validation_id: nfcValidation?.id,
      })
      .eq('id', transaction.id);

    if (updateError) {
      console.error('Error updating transaction:', updateError);
      throw updateError;
    }

    console.log('Transaction validated successfully via NFC');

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
    console.error('NFC validation error:', error);
    return new Response(JSON.stringify({ error: errorMessage }), {
      status: 500,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }
});
