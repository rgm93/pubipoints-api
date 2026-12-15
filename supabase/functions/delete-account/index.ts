import { serve } from 'https://deno.land/std@0.168.0/http/server.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

// Every public table that stores rows owned by a user. Deleting the auth user
// cascades to profiles, but these rows must be removed first — some have no
// FK at all and brewpay_transactions.user_id is NO ACTION.
const USER_TABLES = [
  'push_tokens',
  'brewpay_transactions',
  'pub_transactions',
  'transactions',
  'orders',
  'nfc_validations',
  'notifications',
  'raffle_entries',
  'raffle_winners',
  'user_favorite_drinks',
  'user_favorites',
  'user_promotions',
  'user_pub_points',
  'wallet_passes',
  'wallet_serials',
  'work_hours',
];

serve(async req => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    const authHeader = req.headers.get('Authorization');
    if (!authHeader) {
      throw new Error('No authorization header');
    }

    const supabaseAdmin = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '',
    );

    // Verify the caller's JWT and get their user id
    const token = authHeader.replace('Bearer ', '');
    const {
      data: { user },
      error: authError,
    } = await supabaseAdmin.auth.getUser(token);

    if (authError || !user) {
      throw new Error('Unauthorized');
    }

    const userId = user.id;
    console.log('Deleting account for user:', userId);

    // Delete user-owned rows in every table
    for (const table of USER_TABLES) {
      const { error } = await supabaseAdmin.from(table).delete().eq('user_id', userId);
      if (error) {
        console.error(`Failed to delete from ${table}:`, error);
        throw new Error(`Could not delete your data (${table})`);
      }
    }

    // Remove generated wallet passes for this user
    const { data: passFiles } = await supabaseAdmin.storage
      .from('wallet-passes')
      .list(user.id, { limit: 100 });
    if (passFiles?.length) {
      await supabaseAdmin.storage
        .from('wallet-passes')
        .remove(passFiles.map(f => `${user.id}/${f.name}`));
    }

    // Delete the auth user — cascades to profiles
    const { error: deleteError } = await supabaseAdmin.auth.admin.deleteUser(userId);
    if (deleteError) {
      console.error('Failed to delete auth user:', deleteError);
      throw new Error('Could not delete the account');
    }

    console.log('Account deleted:', userId);
    return new Response(JSON.stringify({ success: true }), {
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  } catch (error) {
    console.error('Delete account error:', error);
    return new Response(JSON.stringify({ error: error.message }), {
      status: 400,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }
});
