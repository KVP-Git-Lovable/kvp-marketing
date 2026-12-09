// Which Facebook Page an ad set promotes. Ad sets made in Meta Ads Manager and imported
// here have no page_id saved, so fall back to what Meta reports, then the default Page.
export function pickAdSetPageId(candidates: {
  stored?: unknown;
  promotedObject?: { page_id?: unknown } | null;
  creativeSpec?: { page_id?: unknown } | null;
  defaultPageId?: unknown;
}): string | null {
  for (const v of [candidates.stored, candidates.promotedObject?.page_id, candidates.creativeSpec?.page_id, candidates.defaultPageId]) {
    const s = v == null ? '' : String(v).trim();
    if (s) return s;
  }
  return null;
}
