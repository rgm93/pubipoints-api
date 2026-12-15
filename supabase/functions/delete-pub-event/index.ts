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

    const { event_id } = await req.json();
    if (!event_id || typeof event_id !== 'string') {
      return j({ error: 'event_id_required' }, 400);
    }

    const supabase = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_ANON_KEY') ?? '',
      { global: { headers: { Authorization: authHeader } } },
    );

    const { data, error } = await supabase
      .from('pub_events')
      .delete()
      .eq('id', event_id)
      .select('id');

    if (error) {
      console.error('[delete-pub-event] db error:', error);
      return j({ error: 'delete_pub_event_failed' }, error.code === '42501' ? 403 : 500);
    }
    if (!data || data.length === 0) {
      return j({ error: 'event_not_found' }, 404);
    }

    return j({ success: true });
  } catch (error) {
    console.error('[delete-pub-event] error:', error);
    return j({ error: error instanceof Error ? error.message : 'internal_error' }, 500);
  }
});
