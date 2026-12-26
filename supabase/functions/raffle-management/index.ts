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
    const supabaseClient = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_ANON_KEY') ?? '',
      {
        global: {
          headers: { Authorization: req.headers.get('Authorization')! },
        },
      }
    );

    const { action, raffleId, pubId, force } = await req.json();

    if (action === 'draw_winners') {
      console.log(`Drawing winners for raffle ${raffleId}`);

      // Get raffle details
      const { data: raffle, error: raffleError } = await supabaseClient
        .from('raffles')
        .select('*')
        .eq('id', raffleId)
        .eq('pub_id', pubId)
        .single();

      if (raffleError || !raffle) {
        throw new Error('Raffle not found');
      }

      if (raffle.winners_selected) {
        throw new Error('Winners already selected for this raffle');
      }

      // force=true permite al dueño finalizar el sorteo antes de la fecha de fin
      if (!force && new Date(raffle.end_date) > new Date()) {
        throw new Error('Raffle has not ended yet');
      }

      // Get all entries for this raffle
      const { data: entries, error: entriesError } = await supabaseClient
        .from('raffle_entries')
        .select('id, user_id')
        .eq('raffle_id', raffleId);

      if (entriesError) {
        throw new Error('Failed to fetch raffle entries');
      }

      if (!entries || entries.length === 0) {
        throw new Error('No entries found for this raffle');
      }

      // Shuffle and select winners
      const shuffledEntries = [...entries].sort(() => Math.random() - 0.5);
      const maxWinners = Math.min(raffle.max_winners, entries.length);
      const winners = shuffledEntries.slice(0, maxWinners);

      // Insert winners
      const winnerInserts = winners.map(winner => ({
        raffle_id: raffleId,
        user_id: winner.user_id,
        pub_id: pubId,
        selected_at: new Date().toISOString(),
      }));

      const { data: insertedWinners, error: winnersError } = await supabaseClient
        .from('raffle_winners')
        .insert(winnerInserts)
        .select('id, user_id');

      if (winnersError) {
        throw new Error('Failed to insert winners');
      }

      // Emite un vale de premio por ganador (pase de wallet canjeable una vez)
      const winnerByUser = new Map((insertedWinners || []).map(w => [w.user_id, w.id]));
      const voucherInserts = winners.map(winner => ({
        raffle_id: raffleId,
        raffle_entry_id: winner.id,
        winner_id: winnerByUser.get(winner.user_id) || null,
        user_id: winner.user_id,
        pub_id: pubId,
        prize: raffle.name,
      }));
      const { error: vouchersError } = await supabaseClient
        .from('raffle_vouchers')
        .insert(voucherInserts);
      if (vouchersError) {
        console.error('Failed to issue raffle vouchers:', vouchersError);
      }

      // Update raffle status
      const { error: updateError } = await supabaseClient
        .from('raffles')
        .update({
          winners_selected: true,
          status: 'ended',
        })
        .eq('id', raffleId);

      if (updateError) {
        throw new Error('Failed to update raffle status');
      }

      // Get winner profiles for response
      const winnerUserIds = winners.map(w => w.user_id);
      const { data: profiles } = await supabaseClient
        .from('profiles')
        .select('id, display_name, email')
        .in('id', winnerUserIds);

      console.log(`Successfully selected ${winners.length} winners for raffle ${raffleId}`);

      return new Response(
        JSON.stringify({
          success: true,
          winners: profiles,
          message: `${winners.length} winner(s) selected successfully!`,
        }),
        {
          headers: { ...corsHeaders, 'Content-Type': 'application/json' },
          status: 200,
        }
      );
    }

    return new Response(JSON.stringify({ error: 'Invalid action' }), {
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      status: 400,
    });
  } catch (error) {
    console.error('Error in raffle-management function:', error);
    return new Response(JSON.stringify({ error: error.message }), {
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      status: 500,
    });
  }
});
