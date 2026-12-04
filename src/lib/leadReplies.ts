/** WhatsApp replies shown against a lead: matched by phone number, after the lead joined a journey. */

export interface LeadEnrollment { journey_id: string; enrolled_at: string }
export interface InboundMessage { from_number: string | null; body: string | null; created_at: string }
export interface RepliedJourney { journeyId: string; journeyName: string; snippet: string; repliedAt: string }

const SNIPPET_LENGTH = 100;
const MIN_PHONE_DIGITS = 7;

/** Last ten digits of a phone number, or null when it is too short to match safely. */
export function phoneKey(phone: string | null | undefined): string | null {
  const digits = (phone || "").replace(/\D/g, "").slice(-10);
  return digits.length >= MIN_PHONE_DIGITS ? digits : null;
}

/** For each journey the lead joined, the first reply from their number at or after they joined. */
export function repliedJourneys(
  phone: string | null | undefined,
  enrollments: LeadEnrollment[],
  inbound: InboundMessage[],
  journeyNames: Map<string, string>,
): RepliedJourney[] {
  const key = phoneKey(phone);
  if (!key) return [];
  const mine = inbound
    .filter((m) => phoneKey(m.from_number) === key)
    .sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at));
  const results: RepliedJourney[] = [];
  for (const e of enrollments) {
    const first = mine.find((m) => Date.parse(m.created_at) >= Date.parse(e.enrolled_at));
    if (!first) continue;
    const text = (first.body || "").trim();
    results.push({
      journeyId: e.journey_id,
      journeyName: journeyNames.get(e.journey_id) || "Journey",
      snippet: text.length > SNIPPET_LENGTH ? `${text.slice(0, SNIPPET_LENGTH)}…` : text,
      repliedAt: first.created_at,
    });
  }
  return results;
}
