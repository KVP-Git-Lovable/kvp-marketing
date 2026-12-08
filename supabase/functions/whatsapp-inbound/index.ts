import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.39.3";
import { claimAutoReply, replyTwiml, validTwilioSignature } from "../_shared/kvp-auto-reply.ts";

// Records WhatsApp replies for KVP Marketing (shown in Journey Analytics → Conversations and
// used for Reply Rate), and answers each new message with the KVP automatic reply, at most once a
// day per number (see _shared/kvp-auto-reply.ts). Point the sender's "incoming messages" webhook here.
const BUILD = 'inbound-autoreply-2026-12-08';
// X-Inbound-Result says what happened (useful when checking the Twilio webhook): stored, stored+replied, duplicate, bad-signature, no-auth-token, error.
const xml = (status = 200, result = 'ignored', reply: string | null = null) =>
  new Response(replyTwiml(reply), { status, headers: { 'Content-Type': 'text/xml', 'X-Inbound-Build': BUILD, 'X-Inbound-Result': result, 'Access-Control-Expose-Headers': 'x-inbound-build, x-inbound-result' } });

serve(async (req) => {
  if (req.method === 'GET') return new Response('ok', { headers: { 'X-Inbound-Build': BUILD, 'Access-Control-Expose-Headers': 'x-inbound-build' } });
  if (req.method !== 'POST') return xml(405);

  try {
    const form = await req.formData();
    const params: Record<string, string> = {};
    form.forEach((v, k) => { if (typeof v === 'string') params[k] = v; });

    const authToken = Deno.env.get('TWILIO_AUTH_TOKEN');
    const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
    const signature = req.headers.get('x-twilio-signature') ?? '';
    // Fail closed: without the auth token we cannot tell Twilio from anyone else.
    if (!authToken) { console.error('whatsapp-inbound: TWILIO_AUTH_TOKEN is not set'); return xml(500, 'no-auth-token'); }
    if (!validTwilioSignature(`${supabaseUrl}/functions/v1/whatsapp-inbound`, params, signature, authToken)) {
      console.warn('whatsapp-inbound: signature mismatch');
      return xml(403, 'bad-signature');
    }

    const sid = params.MessageSid || params.SmsSid;
    const from = (params.From || '').replace(/^whatsapp:/, '');
    const to = (params.To || '').replace(/^whatsapp:/, '');
    if (!sid || !from) return xml(200, 'ignored');

    const supabase = createClient(supabaseUrl, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
    const { data: existing } = await supabase.from('whatsapp_messages').select('id').eq('twilio_sid', sid).maybeSingle();
    if (!existing) {
      const body = params.Body || (Number(params.NumMedia) > 0 ? '[media]' : '');
      const { error } = await supabase.from('whatsapp_messages').insert({
        direction: 'inbound', from_number: from, to_number: to, body, twilio_sid: sid, status: 'received',
        media_url: params.MediaUrl0 || null,
      });
      if (error) { console.error('whatsapp-inbound insert failed:', error.message); return xml(200, 'error'); }
      const reply = await claimAutoReply(supabase, from, to).catch((e) => { console.error('auto-reply failed:', e); return null; });
      return xml(200, reply ? 'stored+replied' : 'stored', reply);
    }
    return xml(200, 'duplicate');
  } catch (err) {
    console.error('whatsapp-inbound failed:', err);
    return xml(200, 'error'); // never make Twilio retry or send an error message to the contact
  }
});
