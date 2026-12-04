/**
 * PostgREST `or=` filter for the Leads Management search box (name, phone or email).
 * The value is quoted, so commas, dots and brackets typed by a user cannot split the filter.
 * Returns null when there is nothing to search for.
 */
export function leadSearchFilter(search: string): string | null {
  const term = search.replace(/["\\]/g, "").trim();
  if (!term) return null;
  return ["name", "phone", "email"].map((column) => `${column}.ilike."%${term}%"`).join(",");
}
