import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.39.3";

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};
const reply = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });

// Replies to a WhatsApp number from the Conversations screen (leads and anyone else who
// has chatted). Same direct-Twilio pattern as whatsapp-send, which stays unchanged for retailers.
serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: { ...corsHeaders, 'x-reply-build': 'whatsapp-reply-2026-12-10' } });

  try {
    const supabase = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
    const authHeader = req.headers.get('Authorization');
    if (!authHeader) return reply(401, { error: 'Missing authorization' });
    const { data: { user }, error: authError } = await supabase.auth.getUser(authHeader.replace('Bearer ', ''));
    if (authError || !user) return reply(401, { error: 'Unauthorized' });

    const { phone, body: messageBody, template_id, template_variables } = await req.json();
    const digits = String(phone || '').replace(/\D/g, '');
    if (digits.length < 10) return reply(400, { error: 'A valid phone number is required' });
    if (!messageBody && !template_id) return reply(400, { error: 'body or template_id is required' });

    const accountSid = Deno.env.get('TWILIO_ACCOUNT_SID');
    const authToken = Deno.env.get('TWILIO_AUTH_TOKEN');
    if (!accountSid || !authToken) return reply(500, { error: 'Twilio credentials not configured' });
    const fromNumber = Deno.env.get('TWILIO_WHATSAPP_NUMBER') || '+917411681616';
    const toNumber = String(phone).trim().startsWith('+') ? `+${digits}` : (digits.length === 10 ? `+91${digits}` : `+${digits}`);

    let template: { id: string; twilio_content_sid: string | null; body: string } | null = null;
    if (template_id) {
      const { data: tmpl, error: tErr } = await supabase.from('whatsapp_templates').select('id, twilio_content_sid, body').eq('id', template_id).single();
      if (tErr || !tmpl) return reply(404, { error: 'Template not found' });
      if (!tmpl.twilio_content_sid) return reply(400, { error: 'Template has not been submitted to Twilio yet' });
      template = tmpl;
    }

    const params: Record<string, string> = { To: `whatsapp:${toNumber}`, From: `whatsapp:${fromNumber}` };
    if (template) {
      params.ContentSid = template.twilio_content_sid!;
      if (template_variables && typeof template_variables === 'object') params.ContentVariables = JSON.stringify(template_variables);
    } else {
      params.Body = String(messageBody);
    }

    const twilioResp = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${accountSid}/Messages.json`, {
      method: 'POST',
      headers: { 'Authorization': `Basic ${btoa(`${accountSid}:${authToken}`)}`, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(params),
    });
    const twilioResult = await twilioResp.json();
    const status = twilioResp.ok ? 'sent' : 'failed';

    await supabase.from('whatsapp_messages').insert({
      direction: 'outbound', from_number: fromNumber, to_number: toNumber,
      body: template ? template.body : String(messageBody), status, twilio_sid: twilioResult?.sid || null,
    });

    if (!twilioResp.ok) {
      const code = Number(twilioResult?.code);
      const friendly = code === 63016 || code === 63015
        ? 'WhatsApp only allows free text within 24 hours of the contact\'s last message. Send an approved template instead.'
        : (twilioResult?.message || 'Twilio send failed');
      return reply(502, { error: friendly, twilio: twilioResult });
    }
    return reply(200, { success: true, sid: twilioResult.sid });
  } catch (err) {
    console.error('whatsapp-reply failed:', err);
    return reply(500, { error: err instanceof Error ? err.message : 'Unexpected error' });
  }
});
