// Plain-language meaning of the Twilio / WhatsApp delivery errors seen most often. Tested in src/lib/kvpAutoReply.test.ts.
const MEANINGS: Record<string, string> = {
  '63016': 'The message was sent outside the 24-hour window without an approved template.',
  '63018': 'Too many messages were sent too quickly; WhatsApp limited the sender.',
  '63024': 'The recipient number is not valid for WhatsApp.',
  '63032': 'The recipient has blocked or opted out of messages from this business.',
  '63049': 'Meta chose not to deliver this marketing message (limits on how many marketing messages a person receives).',
  '131049': 'Meta chose not to deliver this marketing message (limits on how many marketing messages a person receives).',
  '63003': 'The recipient number is not on WhatsApp or cannot be reached.',
  '63112': 'The WhatsApp Business account is restricted or disabled by Meta.',
  '63019': 'WhatsApp could not download the media in the message (a card image or video link).',
  '63021': 'WhatsApp rejected the message content (for example an unsupported media file).',
  '63013': 'The message breaks WhatsApp policy and was not delivered.',
  '21211': 'The phone number is not valid.',
  '21610': 'The recipient has unsubscribed from messages.',
};

export function explainTwilioError(code: string | number | null | undefined): string | null {
  if (code === null || code === undefined || code === '') return null;
  return MEANINGS[String(code)] ?? `Twilio error ${code}. Look it up at https://www.twilio.com/docs/api/errors/${code}`;
}
