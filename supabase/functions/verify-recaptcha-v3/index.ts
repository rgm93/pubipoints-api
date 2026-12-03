import { serve } from 'https://deno.land/std@0.168.0/http/server.ts';

const RECAPTCHA_V3_SECRET_KEY = '6LcpnmYsAAAAAMXLdwMFiziOyNSJjDaK3HROSeyq';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

serve(async req => {
  // Handle CORS preflight requests
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  try {
    const { token } = await req.json();

    if (!token) {
      return new Response(JSON.stringify({ error: 'Token is required' }), {
        status: 400,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    // Verificar token con Google
    const verificationResponse = await fetch(`https://www.google.com/recaptcha/api/siteverify`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: `secret=${RECAPTCHA_V3_SECRET_KEY}&response=${token}`,
    });

    const data = await verificationResponse.json();

    if (!data.success) {
      return new Response(
        JSON.stringify({
          'success': false,
          'error': 'reCAPTCHA verification failed',
          'error-codes': data['error-codes'],
        }),
        {
          status: 400,
          headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        },
      );
    }

    // Análisis de seguridad avanzado
    const securityAnalysis = {
      score: data.score,
      action: data.action,
      hostname: data.hostname,
      challenge_ts: data.challenge_ts,

      // Análisis de riesgo
      riskLevel: getRiskLevel(data.score),
      recommendations: getRecommendations(data.score),

      // Metadata adicional
      timestamp: new Date().toISOString(),
      ip: req.headers.get('x-forwarded-for') || 'unknown',
      userAgent: req.headers.get('user-agent') || 'unknown',
    };

    return new Response(
      JSON.stringify({
        success: true,
        ...data,
        ...securityAnalysis,
      }),
      {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      },
    );
  } catch (error) {
    console.error('Error in reCAPTCHA v3 verification:', error);

    return new Response(
      JSON.stringify({
        success: false,
        error: 'Internal server error',
      }),
      {
        status: 500,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      },
    );
  }
});

function getRiskLevel(score: number): string {
  if (score >= 0.8) return 'LOW';
  if (score >= 0.5) return 'MEDIUM';
  if (score >= 0.3) return 'HIGH';
  return 'CRITICAL';
}

function getRecommendations(score: number): string[] {
  if (score >= 0.8) {
    return ['Permitir acción', 'Monitorear comportamiento'];
  } else if (score >= 0.5) {
    return ['Permitir con precaución', 'Verificación adicional recomendada'];
  } else if (score >= 0.3) {
    return ['Requerir verificación adicional', 'Limitar intentos'];
  } else {
    return ['Bloquear acción', 'Marcar como sospechoso', 'Investigar IP'];
  }
}
