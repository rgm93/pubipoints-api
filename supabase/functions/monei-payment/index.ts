import { serve } from 'https://deno.land/std@0.168.0/http/server.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

interface MoneiPaymentRequest {
  amount: number;
  currency: string;
  orderId: string;
  description: string;
  userId: string;
  paymentMethod: string;
  pubId?: string;
}

interface MoneiPaymentResponse {
  paymentId: string;
  clientSecret: string;
  redirectUrl: string;
  status: string;
}

serve(async req => {
  // Handle CORS preflight requests
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    const supabaseClient = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_ANON_KEY') ?? ''
    );

    const moneiApiKey = Deno.env.get('MONEI_API_KEY');
    const moneiAccountId = Deno.env.get('MONEI_ACCOUNT_ID');

    if (!moneiApiKey || !moneiAccountId) {
      console.error('Missing MONEI configuration');
      throw new Error('MONEI payment service not configured');
    }

    const url = new URL(req.url);
    const action = url.pathname.split('/').pop();

    console.log('MONEI Payment function called:', { action, method: req.method });

    switch (action) {
      case 'create': {
        const paymentData: MoneiPaymentRequest = await req.json();
        console.log('Creating MONEI payment:', paymentData);

        // Create payment with MONEI
        const moneiResponse = await fetch('https://api.monei.com/v1/payments', {
          method: 'POST',
          headers: {
            'Authorization': `pk_${moneiApiKey}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            amount: Math.round(paymentData.amount * 100), // Convert to cents
            currency: paymentData.currency,
            orderId: paymentData.orderId,
            description: paymentData.description,
            callbackUrl: `${Deno.env.get('SUPABASE_URL')}/functions/v1/monei-payment/callback`,
            failUrl: `${req.headers.get('origin')}/payment-failed`,
            successUrl: `${req.headers.get('origin')}/payment-success`,
            paymentMethod: {
              method: paymentData.paymentMethod,
            },
          }),
        });

        if (!moneiResponse.ok) {
          const errorData = await moneiResponse.text();
          console.error('MONEI API error:', errorData);
          throw new Error(`MONEI API error: ${moneiResponse.status}`);
        }

        const moneiData = await moneiResponse.json();
        console.log('MONEI payment created:', moneiData);

        // Store payment in database
        const { error: insertError } = await supabaseClient.from('payments').insert({
          monei_payment_id: moneiData.id,
          amount: paymentData.amount,
          currency: paymentData.currency,
          status: moneiData.status || 'PENDING',
          additional_details: {
            orderId: paymentData.orderId,
            description: paymentData.description,
            userId: paymentData.userId,
            pubId: paymentData.pubId,
          },
        });

        if (insertError) {
          console.error('Error storing payment:', insertError);
          throw new Error('Failed to store payment information');
        }

        // If this is a pub payment, create pub transaction record
        if (paymentData.pubId) {
          const { data: pubData } = await supabaseClient
            .from('pubs')
            .select('points_per_euro')
            .eq('id', paymentData.pubId)
            .single();

          const pointsEarned = pubData
            ? Math.floor(paymentData.amount * pubData.points_per_euro)
            : 0;

          const { error: pubTransactionError } = await supabaseClient
            .from('pub_transactions')
            .insert({
              user_id: paymentData.userId,
              pub_id: paymentData.pubId,
              amount: paymentData.amount,
              points_earned: pointsEarned,
              monei_payment_id: moneiData.id,
              status: 'pending',
            });

          if (pubTransactionError) {
            console.error('Error creating pub transaction:', pubTransactionError);
          }
        }

        const response: MoneiPaymentResponse = {
          paymentId: moneiData.id,
          clientSecret: moneiData.clientSecret || '',
          redirectUrl: moneiData.nextAction?.redirectUrl || '',
          status: moneiData.status || 'PENDING',
        };

        return new Response(JSON.stringify(response), {
          headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        });
      }

      case 'confirm': {
        const { paymentId, paymentToken, userId } = await req.json();
        console.log('Confirming MONEI payment:', { paymentId, userId });

        // Get payment status from MONEI
        const moneiResponse = await fetch(`https://api.monei.com/v1/payments/${paymentId}`, {
          headers: {
            Authorization: `pk_${moneiApiKey}`,
          },
        });

        if (!moneiResponse.ok) {
          throw new Error(`MONEI API error: ${moneiResponse.status}`);
        }

        const moneiData = await moneiResponse.json();
        console.log('MONEI payment status:', moneiData);

        // Update payment in database
        const { error: updateError } = await supabaseClient
          .from('payments')
          .update({ status: moneiData.status })
          .eq('monei_payment_id', paymentId);

        if (updateError) {
          console.error('Error updating payment:', updateError);
        }

        // If payment is successful and it's a pub payment, award points
        if (moneiData.status === 'SUCCEEDED') {
          const { data: pubTransaction } = await supabaseClient
            .from('pub_transactions')
            .select('*, pubs(points_per_euro)')
            .eq('monei_payment_id', paymentId)
            .single();

          if (pubTransaction) {
            // Update pub transaction status
            await supabaseClient
              .from('pub_transactions')
              .update({ status: 'completed' })
              .eq('monei_payment_id', paymentId);

            // Award points to user
            const { data: existingPoints } = await supabaseClient
              .from('user_pub_points')
              .select('points')
              .eq('user_id', userId)
              .eq('pub_id', pubTransaction.pub_id)
              .single();

            const newPoints = (existingPoints?.points || 0) + pubTransaction.points_earned;

            await supabaseClient.from('user_pub_points').upsert(
              {
                user_id: userId,
                pub_id: pubTransaction.pub_id,
                points: newPoints,
              },
              {
                onConflict: 'user_id,pub_id',
              }
            );

            console.log(`Awarded ${pubTransaction.points_earned} points to user ${userId}`);
          }
        }

        return new Response(JSON.stringify(moneiData), {
          headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        });
      }

      case 'status': {
        const { paymentId } = await req.json();
        console.log('Getting MONEI payment status:', paymentId);

        const moneiResponse = await fetch(`https://api.monei.com/v1/payments/${paymentId}`, {
          headers: {
            Authorization: `pk_${moneiApiKey}`,
          },
        });

        if (!moneiResponse.ok) {
          throw new Error(`MONEI API error: ${moneiResponse.status}`);
        }

        const moneiData = await moneiResponse.json();

        return new Response(JSON.stringify(moneiData), {
          headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        });
      }

      case 'callback': {
        // Handle MONEI webhook callback
        const callbackData = await req.json();
        console.log('MONEI callback received:', callbackData);

        // Update payment status in database
        const { error: updateError } = await supabaseClient
          .from('payments')
          .update({ status: callbackData.status })
          .eq('monei_payment_id', callbackData.id);

        if (updateError) {
          console.error('Error updating payment from callback:', updateError);
        }

        return new Response('OK', {
          headers: corsHeaders,
        });
      }

      default:
        return new Response('Not Found', {
          status: 404,
          headers: corsHeaders,
        });
    }
  } catch (error) {
    console.error('Error in MONEI payment function:', error);
    return new Response(JSON.stringify({ error: error.message }), {
      status: 500,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }
});
