/** Marker on the timeline entry added to leads copied from Bharath Sales Navigator (docs/import-bsn-leads). */
export const BSN_IMPORT_SOURCE = "bharath_sales_navigator";

/** True when a lead's activity timeline shows it was copied from Bharath Sales Navigator. */
export function isBsnImported(activity: Array<{ type?: string | null; meta?: unknown }> | null | undefined): boolean {
  return (activity || []).some((a) => a.type === "imported" && (a.meta as { source?: string } | null)?.source === BSN_IMPORT_SOURCE);
}
