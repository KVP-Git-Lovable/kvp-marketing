// Journey engine rules shared by journey-actions and process-journeys. The pure parts are tested in
// src/lib/journeyEngine.test.ts. Keep this file free of imports so both Deno and Vite can load it.
// deno-lint-ignore-file no-explicit-any

export interface BranchNode { id: string; type?: string }
export interface BranchEdge { source: string; target: string }

export interface EntryBranches {
  /** The node each contact is enrolled at and walks forward from. */
  start: string | null;
  /** Meta Ad steps hanging directly off Entry with nothing after them: every contact is added to each. */
  sideAds: string[];
  /** Other direct targets of Entry that cannot run, because a contact follows only one path. */
  ignored: string[];
}

export function entryBranches(nodes: BranchNode[], edges: BranchEdge[]): EntryBranches {
  const entry = nodes.find((n) => n.type === 'entry');
  const targets = [...new Set(entry ? edges.filter((e) => e.source === entry.id).map((e) => e.target) : [])];
  const isLeafAd = (id: string) => nodes.some((n) => n.id === id && n.type === 'meta_ad') && !edges.some((e) => e.source === id);
  const start = targets.find((id) => !isLeafAd(id)) ?? targets[0] ?? null;
  const others = targets.filter((id) => id !== start);
  return { start, sideAds: others.filter(isLeafAd), ignored: others.filter((id) => !isLeafAd(id)) };
}

export interface SideEnrollment { id: string; status: string; current_node_id: string | null; person: string }

/** Enrolled contacts that still need adding to a side Meta Ad step's audience. */
export function sidePushCandidates(
  enrollments: SideEnrollment[], nodeId: string, alreadyLogged: Set<string>, handExcluded: Set<string>,
): SideEnrollment[] {
  const seen = new Set<string>();
  return enrollments.filter((e) => {
    if (!['active', 'completed', 'excluded'].includes(e.status)) return false;
    if (alreadyLogged.has(e.person) || handExcluded.has(e.person) || seen.has(e.person)) return false;
    // Someone sitting on this very step is handled by the normal sweep.
    if (e.status === 'active' && e.current_node_id === nodeId) return false;
    seen.add(e.person);
    return true;
  });
}

/** A contact dropped only because their number cannot receive messages can still see ads. */
export const isHandExclusion = (reason: string | null | undefined): boolean => !(reason || '').startsWith('Permanent delivery failure');

const SENT_STATES = new Set(['sent', 'delivered', 'read']);

/** Message Response conditions decided from the targeted message's delivery status. */
export function statusConditionMatches(condition: string, status: string | null | undefined): boolean {
  const s = status ?? '';
  switch (condition) {
    case 'sent': return SENT_STATES.has(s);
    case 'not_sent': return !SENT_STATES.has(s);
    case 'delivered': return s === 'delivered' || s === 'read';
    case 'not_delivered': return !(s === 'delivered' || s === 'read');
    case 'read': return s === 'read';
    case 'not_read': return s !== 'read';
    case 'failed': case 'undelivered': return s === 'failed';
    default: return false;
  }
}

export const EARLY_EXIT_CONDITIONS = ['sent', 'read', 'delivered', 'replied'];

/** Newest log of the main path: side Meta Ad pushes must not decide a Decision step. */
export function lastPathStatus(
  logs: Array<{ node_id: string | null; channel: string | null; status: string }>, sideAds: string[],
): string | undefined {
  return logs.find((l) => l.channel !== 'ad_response' && !(l.node_id && sideAds.includes(l.node_id)))?.status;
}

const CLAIM_MS = 120_000;

/**
 * Takes one due enrollment so that two overlapping sweeps cannot both act on it. The claim moves
 * next_fire_at two minutes ahead only if nobody else has moved it; if processing then dies, the
 * contact is simply picked up again after that.
 */
export async function claimEnrollment(supabase: any, table: string, enrollment: { id: string; next_fire_at: string }): Promise<boolean> {
  const { data, error } = await supabase.from(table)
    .update({ next_fire_at: new Date(Date.now() + CLAIM_MS).toISOString() })
    .eq('id', enrollment.id).eq('status', 'active').eq('next_fire_at', enrollment.next_fire_at)
    .select('id');
  return !error && (data?.length ?? 0) > 0;
}

/** Reads every row of a query, a page at a time. `page` must return a fresh query for the range. */
export async function readAll<T = any>(page: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: any }>): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; from < 100_000; from += 1000) {
    const { data, error } = await page(from, from + 999);
    if (error) throw error;
    out.push(...(data || []));
    if (!data || data.length < 1000) break;
  }
  return out;
}

/** Contacts added to a List View by hand, limited to its database and to those with a phone number. */
export async function listViewMemberContactIds(supabase: any, listViewId: string, databaseType: string): Promise<string[]> {
  const members = await readAll<{ contact_id: string }>((from, to) => supabase.from('marketing_contact_list_view_members')
    .select('contact_id').eq('list_view_id', listViewId).order('contact_id').range(from, to));
  const ids = members.map((m) => m.contact_id);
  const out: string[] = [];
  for (let i = 0; i < ids.length; i += 150) {
    const { data, error } = await supabase.from('marketing_contacts').select('id')
      .in('id', ids.slice(i, i + 150)).eq('database_type', databaseType).not('phone', 'is', null);
    if (error) throw error;
    out.push(...(data || []).map((r: { id: string }) => r.id));
  }
  return out;
}
