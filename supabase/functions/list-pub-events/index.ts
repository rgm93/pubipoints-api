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
    const { pub_id, from, to, include_inactive = false } = await req.json();
    if (!pub_id || typeof pub_id !== 'string') {
      return j({ error: 'pub_id_required' }, 400);
    }

    const authHeader = req.headers.get('Authorization');
    const headers: Record<string, string> = {};
    if (authHeader) headers.Authorization = authHeader;

    // Cliente con la anon key + JWT del usuario si viene. Por tanto PostgREST
    // aplica exactamente las RLS de pub_events (público/owner/SUPER).
    const supabase = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_ANON_KEY') ?? '',
      { global: { headers } },
    );

    let query = supabase
      .from('pub_events')
      .select('*')
      .eq('pub_id', pub_id)
      .order('starts_at', { ascending: true });

    if (!include_inactive) query = query.eq('is_active', true);
    if (from) query = query.gte('starts_at', from);
    if (to) query = query.lte('starts_at', to);

    const { data, error } = await query;
    if (error) {
      console.error('[list-pub-events] query error:', error);
      return j({ error: 'list_pub_events_failed' }, 500);
    }

    return j({ events: data ?? [] });
  } catch (error) {
    console.error('[list-pub-events] error:', error);
    return j({ error: error instanceof Error ? error.message : 'internal_error' }, 500);
  }
});
