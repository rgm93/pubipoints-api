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

function rpcErrorStatus(code: string) {
  switch (code) {
    case 'unauthenticated':
    case 'not_authenticated':
      return 401;
    case 'raffle_not_found':
      return 404;
    case 'already_entered':
      return 409;
    case 'insufficient_points':
    case 'level_too_low':
      return 403;
    case 'raffle_not_active':
    case 'raffle_not_started':
    case 'raffle_ended':
      return 400;
    default:
      return 500;
  }
}

serve(async req => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders });
  }
  if (req.method !== 'POST') {
    return j({ error: 'method_not_allowed' }, 405);
  }

  try {
    const authHeader = req.headers.get('Authorization');
    if (!authHeader) {
      return j({ error: 'unauthenticated' }, 401);
    }

    const { raffle_id } = await req.json();
    if (!raffle_id || typeof raffle_id !== 'string') {
      return j({ error: 'raffle_id_required' }, 400);
    }

    const supabase = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_ANON_KEY') ?? '',
      { global: { headers: { Authorization: authHeader } } },
    );

    const { data, error } = await supabase.rpc('enter_raffle', { p_raffle_id: raffle_id });
    if (error) {
      const raw = `${error.message ?? ''} ${error.details ?? ''} ${error.hint ?? ''}`;
      const known = [
        'unauthenticated',
        'not_authenticated',
        'raffle_not_found',
        'raffle_not_active',
        'level_too_low',
        'raffle_not_started',
        'raffle_ended',
        'already_entered',
        'insufficient_points',
      ];
      const code = known.find(candidate => raw.includes(candidate)) ?? 'enter_raffle_failed';
      console.error('[enter-raffle] rpc error:', error);
      return j({ error: code }, rpcErrorStatus(code));
    }

    return j(data);
  } catch (error) {
    console.error('[enter-raffle] error:', error);
    return j({ error: error instanceof Error ? error.message : 'internal_error' }, 500);
  }
});
