// The automatic WhatsApp reply for KVP Marketing: one fixed message, sent for every incoming message.
// Used by whatsapp-inbound and webhook-whatsapp, whichever one the Twilio number points to.
// The pure parts are tested in src/lib/kvpAutoReply.test.ts.
// deno-lint-ignore-file no-explicit-any
import { createHmac, timingSafeEqual } from "node:crypto";
import { Buffer } from "node:buffer";

export const KVP_AUTO_REPLY_TEXT =
  'Thanks for contacting QuickApp.ai, powered by KVP Business Solutions Pvt. Ltd. QuickApp has been empowering field sales teams with AI-driven insights, intelligent route planning, and comprehensive performance analytics — even offline.';

const escapeXml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Twilio's response: a reply when text is given, otherwise nothing. */
export function replyTwiml(text?: string | null): string {
  return `<?xml version="1.0" encoding="UTF-8"?><Response>${text ? `<Message>${escapeXml(text)}</Message>` : ''}</Response>`;
}

/** Twilio signs the full URL plus the POST params sorted by key. */
export function validTwilioSignature(url: string, params: Record<string, string>, signature: string, authToken: string): boolean {
  const data = url + Object.keys(params).sort().map((k) => k + params[k]).join('');
  const expected = Buffer.from(createHmac('sha1', authToken).update(data).digest('base64'));
  const given = Buffer.from(signature);
  return expected.length === given.length && timingSafeEqual(expected, given);
}

/**
 * The reply to send to `contact`: always the same fixed text, for every incoming message. The reply is
 * recorded as an outbound message so it shows in the conversation. Returns null only when there is no sender.
 */
export async function claimAutoReply(supabase: any, contact: string, ourNumber: string): Promise<string | null> {
  if (!contact) return null;
  const { error } = await supabase.from('whatsapp_messages').insert({
    direction: 'outbound', from_number: ourNumber || 'unknown', to_number: contact, body: KVP_AUTO_REPLY_TEXT, status: 'auto_reply',
  });
  if (error) console.error('auto-reply: could not record the reply:', error.message);
  return KVP_AUTO_REPLY_TEXT;
}
