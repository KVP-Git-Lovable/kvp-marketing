// Reads lead-form submissions from Meta into meta_lead_submissions. Used by meta-api's "Fetch leads"
// and by the journey engine's "Ad Response" step. Read-only towards Meta; nothing is written to the CRM.
// It uses whatever access the existing Meta connection already has.
// deno-lint-ignore-file no-explicit-any
import { decryptToken } from "./meta-crypto.ts";

export interface LeadSyncAd {
  id: string; // meta_ads.id
  meta_ad_id: string;
  lead_form_id: string;
}

/** The Page's own token when it was synced, otherwise the account token. */
export async function resolveLeadPageToken(supabase: any, encKey: string, accessToken: string, pageId: string): Promise<string> {
  const { data: page } = await supabase.from('meta_pages').select('page_id, page_token_enc').eq('page_id', pageId).limit(1).maybeSingle();
  if (!page) throw new Error('This Facebook Page is not synced yet. Open Communication Center → Meta and sync Pages.');
  return page.page_token_enc ? await decryptToken(page.page_token_enc, encKey) : accessToken;
}

/** Adds any new submissions for one ad, skipping those already stored. */
export async function syncLeadsForAd(
  supabase: any, token: string, ad: LeadSyncAd, graphBase = 'https://graph.facebook.com/v19.0',
): Promise<{ fetched: number; created: number; skipped: number }> {
  let fetched = 0, created = 0, skipped = 0;
  let after: string | null = null;
  for (let page = 0; page < 20; page++) {
    const url = new URL(`${graphBase}/${ad.meta_ad_id}/leads`);
    url.searchParams.set('fields', 'id,created_time,ad_id,form_id,field_data,is_organic');
    url.searchParams.set('limit', '100');
    url.searchParams.set('access_token', token);
    if (after) url.searchParams.set('after', after);
    const resp = await fetch(url.toString());
    const res: any = await resp.json();
    if (!resp.ok || res?.error) throw new Error(res?.error?.message || `Meta API error ${resp.status}`);
    for (const item of (res?.data || []) as Array<Record<string, unknown>>) {
      fetched++;
      const externalId = String(item.id);
      const { data: existing } = await supabase.from('meta_lead_submissions').select('id').eq('external_id', externalId).maybeSingle();
      if (existing) { skipped++; continue; }
      const { error } = await supabase.from('meta_lead_submissions').insert({
        external_id: externalId,
        form_external_id: String(item.form_id || ad.lead_form_id),
        ad_external_id: item.ad_id ? String(item.ad_id) : ad.meta_ad_id,
        ad_id: ad.id,
        created_time: item.created_time ? new Date(String(item.created_time)).toISOString() : null,
        is_organic: item.is_organic == null ? null : !!item.is_organic,
        field_data: item.field_data || [],
      });
      if (error) throw new Error(`Could not save a lead from Meta: ${error.message}`);
      created++;
    }
    after = res?.paging?.cursors?.after && res?.paging?.next ? String(res.paging.cursors.after) : null;
    if (!after) break;
  }
  return { fetched, created, skipped };
}
