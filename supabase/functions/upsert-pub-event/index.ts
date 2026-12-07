import { serve } from 'https://deno.land/std@0.168.0/http/server.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

const EVENT_TYPES = new Set(['concert', 'talk', 'karaoke', 'party', 'promotion', 'other']);
const EVENT_FIELDS = [
  'pub_id',
  'title',
  'description',
  'event_type',
  'url',
  'image_url',
  'starts_at',
  'ends_at',
  'is_active',
] as const;

const j = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });

function dbErrorStatus(error: { code?: string }) {
  if (error.code === '42501') return 403;
  if (error.code === '23514' || error.code === '23503') return 400;
  if (error.code === 'PGRST116') return 404;
  return 500;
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

    const body = await req.json();
    const id = body.id;
    if (id !== undefined && typeof id !== 'string') {
      return j({ error: 'invalid_event_id' }, 400);
    }
    if (body.event_type !== undefined && !EVENT_TYPES.has(body.event_type)) {
      return j({ error: 'invalid_event_type' }, 400);
    }

    const payload: Record<string, unknown> = {};
    for (const field of EVENT_FIELDS) {
      if (body[field] !== undefined) payload[field] = body[field];
    }

    if (!id) {
      for (const required of ['pub_id', 'title', 'starts_at']) {
        if (!payload[required]) return j({ error: `${required}_required` }, 400);
      }
    } else if (Object.keys(payload).length === 0) {
      return j({ error: 'no_fields_to_update' }, 400);
    }

    const supabase = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_ANON_KEY') ?? '',
      { global: { headers: { Authorization: authHeader } } },
    );

    const query = id
      ? supabase.from('pub_events').update(payload).eq('id', id).select().single()
      : supabase.from('pub_events').insert(payload).select().single();

    const { data, error } = await query;
    if (error) {
      console.error('[upsert-pub-event] db error:', error);
      const status = dbErrorStatus(error);
      return j({ error: status === 404 ? 'event_not_found' : 'upsert_pub_event_failed' }, status);
    }

    return j({ event: data });
  } catch (error) {
    console.error('[upsert-pub-event] error:', error);
    return j({ error: error instanceof Error ? error.message : 'internal_error' }, 500);
  }
});
