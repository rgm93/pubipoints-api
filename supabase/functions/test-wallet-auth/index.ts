import { serve } from 'https://deno.land/std@0.168.0/http/server.ts';

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

serve(async req => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: cors });
  // Allow GET for easy testing

  const svcUrl = (Deno.env.get('WALLET_PASS_SERVICE_URL') ?? '').replace(/\/$/, '');
  const svcToken = Deno.env.get('WALLET_PASS_SERVICE_TOKEN') ?? '';

  const result = await fetch(svcUrl + '/test-auth', {
    method: 'POST',
    headers: {
      'Authorization': 'Bearer ' + svcToken,
      'Content-Type': 'application/json',
    },
    body: '{}',
  });

  const body = await result.json();

  return new Response(
    JSON.stringify({
      httpStatus: result.status,
      calledUrl: svcUrl + '/test-auth',
      tokenSentLen: svcToken.length,
      tokenSentPrefix: svcToken.slice(0, 6),
      serviceResponse: body,
    }),
    {
      status: 200,
      headers: { ...cors, 'Content-Type': 'application/json' },
    },
  );
});
