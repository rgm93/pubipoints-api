import { serve } from 'https://deno.land/std@0.168.0/http/server.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

serve(async req => {
  // Handle CORS preflight requests
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    const supabase = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_ANON_KEY') ?? ''
    );

    const { tagId } = await req.json();

    console.log('Getting pub by NFC tag:', tagId);

    const { data: nfcTag, error } = await supabase
      .from('nfc_tags')
      .select(`
        *,
        pubs(id, name, slug, logo_url, description, points_per_euro, is_active, validation_mode)
      `)
      .eq('tag_id', tagId)
      .eq('is_active', true)
      .single();

    if (error || !nfcTag) {
      console.error('NFC tag not found:', error);
      return new Response(
        JSON.stringify({ error: 'NFC tag not found or inactive' }),
        { status: 404, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    // Verify that the pub supports NFC validation
    if (nfcTag.pubs.validation_mode === 'manual') {
      console.log('Pub does not support NFC validation');
      return new Response(
        JSON.stringify({ 
          error: 'This pub does not support NFC validation. Please use manual validation.' 
        }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    console.log('Pub found:', nfcTag.pubs.name);

    return new Response(
      JSON.stringify({ 
        success: true, 
        pub: nfcTag.pubs,
        nfcTag: {
          id: nfcTag.id,
          location_name: nfcTag.location_name,
          latitude: nfcTag.latitude,
          longitude: nfcTag.longitude,
          location_radius_meters: nfcTag.location_radius_meters,
        }
      }),
      { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  } catch (error: unknown) {
    const errorMessage = error instanceof Error ? error.message : 'Unknown error';
    console.error('Error getting pub by NFC tag:', error);
    return new Response(
      JSON.stringify({ error: errorMessage }),
      { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  }
});
