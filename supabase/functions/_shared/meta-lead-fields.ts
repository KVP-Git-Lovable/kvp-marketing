// Pure rules for Meta lead-form data, tested in src/lib/metaLeadFields.test.ts. No imports.
// deno-lint-ignore-file no-explicit-any

export type LeadFieldData = Array<{ name: string; values?: string[] }>;

export function leadFieldMap(fieldData: LeadFieldData | null | undefined): Record<string, string> {
  const map: Record<string, string> = {};
  for (const f of fieldData || []) map[String(f.name).toLowerCase()] = (f.values || []).join(', ');
  return map;
}

const lastTen = (v: string | null | undefined) => {
  const digits = String(v ?? '').replace(/\D/g, '').slice(-10);
  return digits.length >= 7 ? digits : '';
};
const cleanEmail = (v: string | null | undefined) => String(v ?? '').trim().toLowerCase();

/** A submission belongs to a contact when either the phone or the email on the form matches theirs. */
export function leadSubmissionMatches(fieldData: LeadFieldData | null | undefined, phone?: string | null, email?: string | null): boolean {
  const fm = leadFieldMap(fieldData);
  const formPhone = lastTen(fm.phone_number || fm.phone);
  const formEmail = cleanEmail(fm.email);
  return (!!formPhone && formPhone === lastTen(phone)) || (!!formEmail && formEmail === cleanEmail(email));
}

/** The instant form attached to an ad creative as Meta returns it, if any. */
export function leadFormIdOf(creative: any): string | null {
  const spec = creative?.object_story_spec;
  const id = spec?.link_data?.call_to_action?.value?.lead_gen_form_id ?? spec?.video_data?.call_to_action?.value?.lead_gen_form_id;
  return id ? String(id) : null;
}

/** Turns Meta's permission refusals into something a user can act on; other messages pass through. */
export function explainLeadError(message: string): string {
  if (/leads_retrieval|pages_manage_ads|\(#200\)|\(#10\)|permission/i.test(message)) {
    return `Meta did not allow reading lead answers: the connected Meta account lacks the lead permission (leads_retrieval) for this Page. Meta said: ${message}`;
  }
  return message;
}
