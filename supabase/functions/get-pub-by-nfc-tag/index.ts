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
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '',
    );

    const { tagId } = await req.json();
    const rawTagId = String(tagId ?? '')
      .trim()
      .toUpperCase()
      .replace(/[:\s\-]/g, '');
    const normalizedTagId = rawTagId.length % 2 !== 0 ? '0' + rawTagId : rawTagId;

    console.log('Getting pub by NFC tag:', normalizedTagId);

    const { data: nfcTags, error } = await supabase
      .from('nfc_tags')
      .select(
        `
        *,
        pubs(id, name, slug, logo_url, description, points_per_euro, is_active, validation_mode)
      `,
      )
      .eq('is_active', true)
      .not('tag_id', 'is', null);

    const nfcTag =
      nfcTags?.find(
        (item: { id?: string; tag_id?: string | null }) =>
          (() => {
            const s = String(item.tag_id ?? '')
              .trim()
              .toUpperCase()
              .replace(/[:\s\-]/g, '');
            return s.length % 2 !== 0 ? '0' + s : s;
          })() === normalizedTagId ||
          (() => {
            const s = String(item.id ?? '')
              .trim()
              .toUpperCase()
              .replace(/[:\s\-]/g, '');
            return s.length % 2 !== 0 ? '0' + s : s;
          })() === normalizedTagId,
      ) ?? null;

    if (error || !nfcTag) {
      console.error('NFC tag not found for physical ID:', normalizedTagId, error);
      return new Response(
        JSON.stringify({ success: false, message: 'NFC tag not found or inactive' }),
        {
          status: 200,
          headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        },
      );
    }

    // Verify that the pub supports NFC validation
    if (!['nfc', 'both'].includes(nfcTag.pubs.validation_mode)) {
      console.log('Pub does not support NFC validation');
      return new Response(
        JSON.stringify({
          success: false,
          message: 'This pub does not support NFC validation. Please use manual validation.',
        }),
        { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } },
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
        },
      }),
      { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } },
    );
  } catch (error: unknown) {
    const errorMessage = error instanceof Error ? error.message : 'Unknown error';
    console.error('Error getting pub by NFC tag:', error);
    return new Response(JSON.stringify({ success: false, message: errorMessage }), {
      status: 200,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }
});
