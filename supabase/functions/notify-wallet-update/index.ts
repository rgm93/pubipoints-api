import { serve } from 'https://deno.land/std@0.168.0/http/server.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

const walletPassServiceUrl = Deno.env.get('WALLET_PASS_SERVICE_URL') ?? '';
const walletPassServiceToken = Deno.env.get('WALLET_PASS_SERVICE_TOKEN') ?? '';
const passTypeId = Deno.env.get('APPLE_PASS_TYPE_IDENTIFIER') ?? '';

// SHA-256(userId:pubId) → first 32 hex chars — must match server.js createSerialNumber
async function computeSerialNumber(userId: string, pubId: string): Promise<string> {
  const data = new TextEncoder().encode(`${userId}:${pubId}`);
  const hashBuffer = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(hashBuffer))
    .map(b => b.toString(16).padStart(2, '0'))
    .join('')
    .slice(0, 32);
}

serve(async req => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    const supabaseClient = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_ANON_KEY') ?? '',
      { global: { headers: { Authorization: req.headers.get('Authorization') ?? '' } } },
    );

    const {
      data: { user },
      error: userError,
    } = await supabaseClient.auth.getUser();

    if (userError || !user) {
      return new Response(JSON.stringify({ error: 'Unauthorized' }), {
        status: 401,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    const { pub_id, platform = 'ios' } = await req.json();
    if (!pub_id) {
      return new Response(JSON.stringify({ error: 'Missing pub_id' }), {
        status: 400,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    if (!walletPassServiceUrl || !walletPassServiceToken) {
      return new Response(
        JSON.stringify({ success: false, message: 'Wallet service not configured' }),
        { headers: { ...corsHeaders, 'Content-Type': 'application/json' } },
      );
    }

    const baseUrl = walletPassServiceUrl.replace(/\/$/, '');
    let result: Record<string, unknown> = {};

    if (platform === 'android') {
      // Google Wallet: PATCH loyalty object with current points
      const updateResponse = await fetch(`${baseUrl}/update-google-pass`, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${walletPassServiceToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ user_id: user.id, pub_id }),
      });
      result = updateResponse.ok ? await updateResponse.json() : { success: false };
    } else {
      // iOS: send APNs push so Wallet fetches the updated .pkpass
      if (!passTypeId) {
        return new Response(
          JSON.stringify({ success: false, message: 'APPLE_PASS_TYPE_IDENTIFIER not set' }),
          { headers: { ...corsHeaders, 'Content-Type': 'application/json' } },
        );
      }
      const serialNumber = await computeSerialNumber(user.id, pub_id);
      const pushResponse = await fetch(`${baseUrl}/push-update`, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${walletPassServiceToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ serial_number: serialNumber, pass_type_id: passTypeId }),
      });
      result = pushResponse.ok ? await pushResponse.json() : { success: false };
    }

    return new Response(JSON.stringify({ success: true, result }), {
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  } catch (error) {
    console.error('notify-wallet-update error:', error);
    return new Response(
      JSON.stringify({
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error',
      }),
      { headers: { ...corsHeaders, 'Content-Type': 'application/json' } },
    );
  }
});
