import { serve } from 'https://deno.land/std@0.168.0/http/server.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  try {
    const { email, token, type } = await req.json();

    // Crear cliente de Supabase
    const supabaseClient = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
    );

    // Si es un email de confirmación, personalizar el contenido
    if (type === 'signup') {
      // Obtener datos del usuario
      const { data: userData } = await supabaseClient
        .from('users')
        .select('username, display_name')
        .eq('id', token.split('_')[0])
        .single();

      const userName = userData?.username || userData?.display_name || 'Usuario';

      // Aquí podrías integrar con un servicio de email personalizado
      // como SendGrid, Resend, o tu propio SMTP
      
      console.log('Email de confirmación personalizado para:', {
        email,
        userName,
        token,
        type: 'signup'
      });

      // Ejemplo con Resend (necesitarías configurar la API key)
      /*
      const { data, error } = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${Deno.env.get('RESEND_API_KEY')}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          from: 'no-reply@pubify.es',
          to: [email],
          subject: '¡Bienvenido a Pubify! Confirma tu cuenta',
          html: `
            <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
              <div style="background: linear-gradient(135deg, #667eea 0%, #764ba2 100%); padding: 20px; text-align: center;">
                <h1 style="color: white; margin: 0;">🍺 Pubify</h1>
              </div>
              <div style="padding: 30px; background: #f9f9f9;">
                <h2 style="color: #333;">¡Hola ${userName}!</h2>
                <p style="color: #666; line-height: 1.6;">
                  Gracias por registrarte en Pubify. Para completar tu registro, 
                  por favor confirma tu cuenta haciendo clic en el siguiente enlace:
                </p>
                <div style="text-align: center; margin: 30px 0;">
                  <a href="${Deno.env.get('SITE_URL')}/auth?token=${token}&type=signup" 
                     style="background: #667eea; color: white; padding: 12px 30px; 
                            text-decoration: none; border-radius: 5px; display: inline-block;">
                    Confirmar Cuenta
                  </a>
                </div>
                <p style="color: #999; font-size: 14px;">
                  Si no solicitaste este registro, puedes ignorar este email.
                </p>
              </div>
              <div style="background: #333; color: white; padding: 20px; text-align: center;">
                <p style="margin: 0;">© 2024 Pubify. Todos los derechos reservados.</p>
              </div>
            </div>
          `,
        }),
      });

      if (error) {
        console.error('Error sending email:', error);
        return new Response(
          JSON.stringify({ error: 'Error sending email' }),
          { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
        );
      }
      */
    }

    return new Response(
      JSON.stringify({ message: 'Email processed successfully' }),
      { headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  } catch (error) {
    console.error('Error in email function:', error);
    return new Response(
      JSON.stringify({ error: error.message }),
      { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  }
});
