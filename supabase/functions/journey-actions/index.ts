import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.39.3";
import { adScheduleModeOf, resolveAdSchedule } from "../_shared/meta-ad-schedule.ts";
import { adBudgetModeOf, resolveAdBudget } from "../_shared/meta-ad-budget.ts";
import { matchingInstLeadIds } from "../_shared/agentic-marketing-lead-fields.ts";
import { entryBranches, listViewMemberContactIds } from "../_shared/journey-engine.ts";

const JOURNEY_OBJECTIVES = new Set(['lead_generation', 'engagement', 'awareness', 'conversion', 're_engagement', 'event_promotion']);

// Optional "campaign" fields on a journey. Blank/undefined means "leave as is" on
// update and NULL on create. Objective is accepted on create only (immutable after).
function parseCampaignFields(body: Record<string, unknown>, allowObjective: boolean): { fields: Record<string, unknown>; error?: string } {
  const fields: Record<string, unknown> = {};
  const blank = (v: unknown) => v === null || v === '';
  if (allowObjective && body.objective !== undefined) {
    if (blank(body.objective)) fields.objective = null;
    else if (typeof body.objective === 'string' && JOURNEY_OBJECTIVES.has(body.objective)) fields.objective = body.objective;
    else return { fields, error: 'Invalid objective' };
  }
  for (const key of ['start_date', 'end_date'] as const) {
    if (body[key] === undefined) continue;
    if (blank(body[key])) { fields[key] = null; continue; }
    const d = new Date(String(body[key]));
    if (Number.isNaN(d.getTime())) return { fields, error: `Invalid ${key}` };
    fields[key] = d.toISOString();
  }
  if (body.budget_cap !== undefined) {
    if (blank(body.budget_cap)) fields.budget_cap = null;
    else {
      const n = Number(body.budget_cap);
      if (!Number.isFinite(n) || n < 0) return { fields, error: 'budget_cap must be a number >= 0' };
      fields.budget_cap = n;
    }
  }
  // Planning fields (informational only; the sending engine never reads them).
  if (body.expected_revenue !== undefined) {
    if (blank(body.expected_revenue)) fields.expected_revenue = null;
    else {
      const n = Number(body.expected_revenue);
      if (!Number.isFinite(n) || n < 0) return { fields, error: 'expected_revenue must be a number >= 0' };
      fields.expected_revenue = n;
    }
  }
  if (body.expected_response_pct !== undefined) {
    if (blank(body.expected_response_pct)) fields.expected_response_pct = null;
    else {
      const n = Number(body.expected_response_pct);
      if (!Number.isFinite(n) || n < 0 || n > 100) return { fields, error: 'expected_response_pct must be between 0 and 100' };
      fields.expected_response_pct = n;
    }
  }
  if (body.owner_id !== undefined) {
    if (blank(body.owner_id)) fields.owner_id = null;
    else if (typeof body.owner_id === 'string' && /^[0-9a-f-]{36}$/i.test(body.owner_id)) fields.owner_id = body.owner_id;
    else return { fields, error: 'Invalid owner_id' };
  }
  if (body.description !== undefined) {
    fields.description = blank(body.description) ? null : String(body.description).slice(0, 2000);
  }
  if (fields.start_date && fields.end_date && new Date(String(fields.end_date)) <= new Date(String(fields.start_date))) {
    return { fields, error: 'end_date must be after start_date' };
  }
  return { fields };
}

// ---- Meta Ad node helpers (schedule + pause/resume of the linked Ad Set) ----
// All best effort: a Meta-side problem is recorded on journey_meta_ad_links and reported,
// but never blocks publishing or pausing a journey.
// deno-lint-ignore no-explicit-any
async function callMetaApi(supabaseUrl: string, authHeader: string, payload: Record<string, unknown>): Promise<{ ok: boolean; body: any; error: string | null }> {
  try {
    const resp = await fetch(`${supabaseUrl}/functions/v1/meta-api`, {
      method: 'POST', headers: { Authorization: authHeader, 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
    });
    const body = await resp.json().catch(() => ({}));
    const error = body?.error ? String(body.error) : (!resp.ok ? `HTTP ${resp.status}` : null);
    return { ok: !error, body, error };
  } catch (e) {
    return { ok: false, body: {}, error: e instanceof Error ? e.message : String(e) };
  }
}

// Applies each Meta Ad node's schedule and then its budget to the linked Ad Set (schedule first, because a
// lifetime budget needs the end date). Results are recorded on journey_meta_ad_links.
// deno-lint-ignore no-explicit-any
async function applyMetaAdSchedules(supabase: any, supabaseUrl: string, authHeader: string, journey: any, onlyNodeId?: string) {
  const results: Array<{ node_id: string; status: 'applied' | 'skipped' | 'failed'; message?: string }> = [];
  const nodes = (journey.canvas_data?.nodes || []).filter((n: any) => n.type === 'meta_ad' && n.data?.ad_set_row_id && (!onlyNodeId || n.id === onlyNodeId));
  for (const node of nodes) {
    const scheduleOn = adScheduleModeOf(node.data) !== 'none';
    const budgetOn = adBudgetModeOf(node.data) !== 'none';
    if (!scheduleOn && !budgetOn) { results.push({ node_id: node.id, status: 'skipped' }); continue; }
    const saveLink = (fields: Record<string, unknown>) =>
      supabase.from('journey_meta_ad_links').update({ ...fields, updated_at: new Date().toISOString() }).eq('journey_id', journey.id).eq('node_id', node.id);
    const fail = async (message: string) => {
      await saveLink({ last_error: message });
      results.push({ node_id: node.id, status: 'failed', message });
    };

    const notes: string[] = [];
    let applied = false;
    let endIso: string | null = null;

    if (scheduleOn) {
      const plan = resolveAdSchedule(node.data, { start_date: journey.start_date, end_date: journey.end_date });
      if (plan.errors.length > 0) { await fail(plan.errors.join(' ')); continue; }
      if (plan.apply && (plan.start || plan.end)) {
        const r = await callMetaApi(supabaseUrl, authHeader, { action: 'ad_sets_set_schedule', ad_set_id: node.data.ad_set_row_id, start_at: plan.start ?? undefined, end_at: plan.end ?? undefined });
        if (!r.ok) { await fail(r.error ?? 'Meta rejected the schedule'); continue; }
        await saveLink({ applied_start_at: r.body?.start_at ?? null, applied_end_at: r.body?.end_at ?? null, applied_at: new Date().toISOString(), last_error: null });
        if (r.body?.note) notes.push(r.body.note);
        endIso = plan.end;
        applied = true;
      } else if (plan.warnings[0]) {
        notes.push(plan.warnings[0]);
      }
    }

    if (budgetOn) {
      if (!endIso) {
        const { data: adSet } = await supabase.from('meta_ad_sets').select('end_at').eq('id', node.data.ad_set_row_id).maybeSingle();
        endIso = adSet?.end_at ?? null;
      }
      const budget = resolveAdBudget(node.data, journey.budget_cap, endIso);
      if (budget.errors.length > 0) { await fail(budget.errors.join(' ')); continue; }
      if (budget.apply && budget.type && budget.amount !== null) {
        const r = await callMetaApi(supabaseUrl, authHeader, { action: 'ad_sets_set_budget', ad_set_id: node.data.ad_set_row_id, budget_type: budget.type, amount: budget.amount });
        if (!r.ok) { await fail(r.error ?? 'Meta rejected the budget'); continue; }
        await saveLink({ applied_budget: budget.amount, applied_budget_type: budget.type, applied_at: new Date().toISOString(), last_error: null });
        notes.push(...budget.warnings);
        applied = true;
      }
    }

    results.push({ node_id: node.id, status: applied ? 'applied' : 'skipped', message: notes[0] });
    if (applied && notes.length > 0) await saveLink({ last_error: notes[0] });
  }
  return results;
}

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
  // Visible on every response (even a 401) so a deploy can be verified without a login.
  'X-Journeys-Build': 'lead-port-2026-12-04',
};

// Journey CRUD + control, targeting this project's own `retailers` table as
// the audience (not a standalone contact list). A journey's `filters` select
// a retailer segment (category / territory_id / beat_id); publishing a
// journey enrolls the current matching retailers as a one-time snapshot.
// process-journeys then advances each enrollment's step sequence on a cron.

interface AudienceFilter {
  category?: string;
  territory_id?: string;
  beat_id?: string;
}

async function matchingRetailerIds(supabase: any, filters: AudienceFilter): Promise<string[]> {
  let query = supabase.from('retailers').select('id').not('phone', 'is', null);
  if (filters.category) query = query.eq('category', filters.category);
  if (filters.territory_id) query = query.eq('territory_id', filters.territory_id);
  if (filters.beat_id) query = query.eq('beat_id', filters.beat_id);
  const { data, error } = await query;
  if (error) throw error;
  return (data || []).map((r: { id: string }) => r.id);
}

// Marketing-contact audience path (Institutional/Distributor/Event databases).
// Fully parallel to the retailer path above — kept separate rather than
// merged, since journeys targeting marketing_contacts enroll into their
// own marketing_journey_enrollments table, never journey_enrollments.
const MARKETING_SEGMENT_TYPES = new Set(['marketing_institutional', 'marketing_distributor', 'marketing_event']);
function marketingDatabaseType(segmentType: string): 'institutional' | 'distributor' | 'event' {
  if (segmentType === 'marketing_institutional') return 'institutional';
  if (segmentType === 'marketing_event') return 'event';
  return 'distributor';
}

// Leads audience path (inst_leads) — new plumbing, parallel to the retailer and
// marketing-contact paths above. Leads enroll into their own inst_leads_journey_enrollments
// table. filters stores { conditions } directly (no separate list-view indirection, since
// nothing else currently needs to share a saved Leads filter).
const INST_LEADS_SEGMENT_TYPE = 'inst_leads';
interface MarketingFilterRow {
  field: 'name' | 'phone' | 'email' | 'website' | 'state' | 'country';
  operator: 'equals' | 'not_equals' | 'contains' | 'is_any_of' | 'is_empty' | 'is_not_empty';
  value?: string | string[];
}
const MARKETING_ALLOWED_FIELDS = new Set(['name', 'phone', 'email', 'website', 'state', 'country']);
function applyMarketingFilters(query: any, filters: MarketingFilterRow[]) {
  for (const f of filters) {
    if (!MARKETING_ALLOWED_FIELDS.has(f.field)) continue;
    switch (f.operator) {
      case 'equals': query = query.eq(f.field, f.value); break;
      case 'not_equals': query = query.neq(f.field, f.value); break;
      case 'contains': query = query.ilike(f.field, `%${f.value}%`); break;
      case 'is_any_of': query = query.in(f.field, Array.isArray(f.value) ? f.value : [f.value]); break;
      case 'is_empty': query = query.or(`${f.field}.is.null,${f.field}.eq.`); break;
      case 'is_not_empty': query = query.not(f.field, 'is', null).neq(f.field, ''); break;
    }
  }
  return query;
}
// A journey's `filters` stores { list_view_id } for a marketing segment;
// the list view's own filters are always resolved live (never snapshotted).
async function resolveMarketingListView(supabase: any, listViewId: string): Promise<{ databaseType: string; filters: MarketingFilterRow[] }> {
  const { data, error } = await supabase.from('marketing_contact_list_views').select('database_type, filters').eq('id', listViewId).single();
  if (error) throw error;
  return { databaseType: data.database_type, filters: Array.isArray(data.filters) ? data.filters : [] };
}
async function matchingMarketingContactIds(supabase: any, databaseType: string, filters: MarketingFilterRow[], listViewId?: string): Promise<string[]> {
  let query = supabase.from('marketing_contacts').select('id').eq('database_type', databaseType).not('phone', 'is', null);
  query = applyMarketingFilters(query, filters);
  const { data, error } = await query;
  if (error) throw error;
  const ids = new Set<string>((data || []).map((r: { id: string }) => r.id));
  // A List View also holds the contacts added to it by hand, whatever its filters say.
  if (listViewId) {
    for (const id of await listViewMemberContactIds(supabase, listViewId, databaseType)) ids.add(id);
  }
  return Array.from(ids);
}

// Graph canvas helpers (nodes/edges format). `steps[]` journeys (legacy,
// linear) keep their own code path untouched below for zero regression.
function findNextNodeId(nodeId: string, edges: Array<{ source: string; target: string; sourceHandle?: string | null }>, handle?: string): string | null {
  const edge = handle
    ? edges.find((e) => e.source === nodeId && e.sourceHandle === handle)
    : edges.find((e) => e.source === nodeId);
  return edge?.target ?? null;
}

function entryAudienceFilter(nodes: Array<{ type: string; data?: any }>): AudienceFilter {
  const entry = nodes.find((n) => n.type === 'entry');
  const category = entry?.data?.category;
  return category && category !== 'any' ? { category } : {};
}

function nextFireAtForNode(nodeId: string | null, nodes: Array<{ id: string; type: string; data?: any }>): string {
  const node = nodeId ? nodes.find((n) => n.id === nodeId) : null;
  if (node?.type === 'delay') {
    const duration = Number(node.data?.duration) || 0;
    const unitMs = node.data?.unit === 'days' ? 86400000 : 3600000;
    return new Date(Date.now() + duration * unitMs).toISOString();
  }
  return new Date().toISOString();
}

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
    const supabaseServiceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
    const supabase = createClient(supabaseUrl, supabaseServiceKey);

    const authHeader = req.headers.get('Authorization');
    if (!authHeader) {
      return new Response(JSON.stringify({ error: 'Missing authorization' }), {
        status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }
    const { data: { user }, error: authError } = await supabase.auth.getUser(authHeader.replace('Bearer ', ''));
    if (authError || !user) {
      return new Response(JSON.stringify({ error: 'Unauthorized' }), {
        status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    if (req.method === 'GET') {
      const url = new URL(req.url);
      const journeyId = url.searchParams.get('id');

      if (journeyId) {
        const { data: journey, error } = await supabase.from('journeys').select('*').eq('id', journeyId).is('deleted_at', null).single();
        if (error) {
          return new Response(JSON.stringify({ error: error.message }), {
            status: 404, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
          });
        }
        const isMarketing = MARKETING_SEGMENT_TYPES.has(journey.segment_type);
        const isInstLeads = journey.segment_type === INST_LEADS_SEGMENT_TYPE;
        const enrollmentsTable = isMarketing ? 'marketing_journey_enrollments' : isInstLeads ? 'inst_leads_journey_enrollments' : 'journey_enrollments';
        const { count: enrolledCount } = await supabase
          .from(enrollmentsTable).select('id', { count: 'exact', head: true }).eq('journey_id', journeyId);
        const { count: completedCount } = await supabase
          .from(enrollmentsTable).select('id', { count: 'exact', head: true }).eq('journey_id', journeyId).eq('status', 'completed');
        const { data: schedule } = await supabase.from('journey_schedules').select('*').eq('journey_id', journeyId).maybeSingle();
        const { data: excludedRows } = isMarketing
          ? await supabase.from('marketing_journey_excluded_contacts').select('id, contact_id, reason, excluded_at, marketing_contacts(name, phone)').eq('journey_id', journeyId)
          : isInstLeads
          ? await supabase.from('inst_leads_journey_excluded_contacts').select('id, lead_id, reason, excluded_at, inst_leads(lead_name, phone)').eq('journey_id', journeyId)
          : await supabase.from('journey_excluded_contacts').select('id, retailer_id, reason, excluded_at, retailers(name, phone)').eq('journey_id', journeyId);
        const { data: costSettings } = await supabase.from('journey_cost_settings').select('*').eq('journey_id', journeyId).maybeSingle();
        const { count: sentCount } = await supabase
          .from('journey_message_log').select('id', { count: 'exact', head: true }).eq('journey_id', journeyId).eq('status', 'sent').eq('channel', 'whatsapp');
        return new Response(JSON.stringify({
          ...journey, enrolled_count: enrolledCount || 0, completed_count: completedCount || 0,
          schedule: schedule || null, excluded_contacts: excludedRows || [],
          cost_settings: costSettings || null, sent_message_count: sentCount || 0,
        }), {
          headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        });
      }

      const { data: journeys, error } = await supabase
        .from('journeys').select('*, journey_schedules(schedule_type)').is('deleted_at', null).order('updated_at', { ascending: false });
      if (error) {
        return new Response(JSON.stringify({ error: error.message }), {
          status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        });
      }
      const withCounts = await Promise.all((journeys || []).map(async (j: any) => {
        const enrollmentsTable = MARKETING_SEGMENT_TYPES.has(j.segment_type) ? 'marketing_journey_enrollments' : j.segment_type === INST_LEADS_SEGMENT_TYPE ? 'inst_leads_journey_enrollments' : 'journey_enrollments';
        const { count } = await supabase.from(enrollmentsTable).select('id', { count: 'exact', head: true }).eq('journey_id', j.id);
        const { journey_schedules, ...rest } = j;
        const schedule_type = Array.isArray(journey_schedules) ? journey_schedules[0]?.schedule_type ?? null : journey_schedules?.schedule_type ?? null;
        return { ...rest, enrolled_count: count || 0, schedule_type };
      }));
      return new Response(JSON.stringify(withCounts), { headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
    }

    if (req.method === 'DELETE') {
      // Soft delete: moves the journey to a 30-day trash instead of
      // erasing it immediately. Nothing else (enrollments, message log,
      // schedule, exclusions, cost settings) is touched, so restore is
      // lossless. An active journey is force-paused so it stops sending
      // while trashed; process-journeys also independently excludes any
      // deleted_at-set journey from its sweeps regardless of status.
      const { journey_id } = await req.json();
      const { data: current } = await supabase.from('journeys').select('status').eq('id', journey_id).is('deleted_at', null).maybeSingle();
      if (!current) {
        return new Response(JSON.stringify({ error: 'Journey not found' }), {
          status: 404, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        });
      }
      const { error } = await supabase.from('journeys').update({
        deleted_at: new Date().toISOString(),
        deleted_by: user.id,
        status: current.status === 'active' ? 'paused' : current.status,
      }).eq('id', journey_id);
      if (error) {
        return new Response(JSON.stringify({ error: error.message }), {
          status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ success: true }), { headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
    }

    if (req.method === 'POST') {
      const body = await req.json();
      const action = body.action || 'create';

      // Lets the screens offer only what the deployed engine can actually run.
      if (action === 'features') {
        return new Response(JSON.stringify({ engine_features: ['sent_conditions', 'skip_audience_push', 'entry_side_ads', 'ad_response'] }), {
          headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        });
      }

      if (action === 'create') {
        const { name, filters, steps, nodes, edges, segment_type, list_view_id } = body;
        const hasGraph = Array.isArray(nodes) && nodes.length > 0;
        const hasSteps = Array.isArray(steps) && steps.length > 0;
        if (!name || (!hasGraph && !hasSteps)) {
          return new Response(JSON.stringify({ error: 'name and at least one step/node are required' }), {
            status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
          });
        }
        const canvas_data = hasGraph ? { nodes, edges: edges || [] } : { steps };
        const isMarketing = MARKETING_SEGMENT_TYPES.has(segment_type);
        const isInstLeads = segment_type === INST_LEADS_SEGMENT_TYPE;
        const campaign = parseCampaignFields(body, true);
        if (campaign.error) {
          return new Response(JSON.stringify({ error: campaign.error }), {
            status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
          });
        }
        const { data, error } = await supabase.from('journeys').insert({
          ...campaign.fields,
          name,
          segment_type: isMarketing || isInstLeads ? segment_type : 'retailers',
          filters: isMarketing ? { list_view_id } : isInstLeads ? { conditions: filters?.conditions || [] } : (hasGraph ? entryAudienceFilter(nodes) : (filters || {})),
          canvas_data,
          status: 'draft',
          created_by: user.id,
          owner_id: campaign.fields.owner_id ?? user.id,
        }).select().single();
        if (error) {
          return new Response(JSON.stringify({ error: error.message }), {
            status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
          });
        }
        return new Response(JSON.stringify(data), { status: 201, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
      }

      if (action === 'update') {
        const { journey_id, name, filters, steps, nodes, edges, segment_type, list_view_id } = body;
        if (!journey_id) {
          return new Response(JSON.stringify({ error: 'journey_id is required' }), {
            status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
          });
        }
        let effectiveSegmentType = segment_type;
        if (effectiveSegmentType === undefined) {
          const { data: existingJourney } = await supabase.from('journeys').select('segment_type').eq('id', journey_id).maybeSingle();
          effectiveSegmentType = existingJourney?.segment_type;
        }
        const isMarketing = MARKETING_SEGMENT_TYPES.has(effectiveSegmentType);
        const isInstLeads = effectiveSegmentType === INST_LEADS_SEGMENT_TYPE;
        const campaign = parseCampaignFields(body, false);
        if (campaign.error) {
          return new Response(JSON.stringify({ error: campaign.error }), {
            status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
          });
        }
        const updates: Record<string, unknown> = { ...campaign.fields };
        if (name !== undefined) updates.name = name;
        if (segment_type !== undefined) updates.segment_type = isMarketing || isInstLeads ? segment_type : 'retailers';
        if (isMarketing) {
          if (list_view_id !== undefined) updates.filters = { list_view_id };
          if (nodes !== undefined) updates.canvas_data = { nodes, edges: edges || [] };
          else if (steps !== undefined) updates.canvas_data = { steps };
        } else if (isInstLeads) {
          if (filters?.conditions !== undefined) updates.filters = { conditions: filters.conditions };
          if (nodes !== undefined) updates.canvas_data = { nodes, edges: edges || [] };
          else if (steps !== undefined) updates.canvas_data = { steps };
        } else if (nodes !== undefined) {
          updates.canvas_data = { nodes, edges: edges || [] };
          updates.filters = filters !== undefined ? filters : entryAudienceFilter(nodes);
        } else {
          if (filters !== undefined) updates.filters = filters;
          if (steps !== undefined) updates.canvas_data = { steps };
        }
        const { data, error } = await supabase.from('journeys').update(updates).eq('id', journey_id).is('deleted_at', null).select().single();
        if (error) {
          return new Response(JSON.stringify({ error: error.message }), {
            status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
          });
        }
        return new Response(JSON.stringify(data), { headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
      }

      if (action === 'preview-audience') {
        const { filters, segment_type, list_view_id } = body;
        if (MARKETING_SEGMENT_TYPES.has(segment_type)) {
          if (!list_view_id) {
            return new Response(JSON.stringify({ count: 0 }), { headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
          }
          const { databaseType, filters: lvFilters } = await resolveMarketingListView(supabase, list_view_id);
          const ids = await matchingMarketingContactIds(supabase, databaseType, lvFilters, list_view_id);
          return new Response(JSON.stringify({ count: ids.length }), { headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
        }
        if (segment_type === INST_LEADS_SEGMENT_TYPE) {
          const ids = await matchingInstLeadIds(supabase, filters?.conditions || []);
          return new Response(JSON.stringify({ count: ids.length }), { headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
        }
        const ids = await matchingRetailerIds(supabase, filters || {});
        return new Response(JSON.stringify({ count: ids.length }), { headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
      }

      if (action === 'publish') {
        const { journey_id, reentry } = body;
        if (!journey_id) {
          return new Response(JSON.stringify({ error: 'journey_id is required' }), {
            status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
          });
        }
        const { data: journey, error: jErr } = await supabase.from('journeys').select('*').eq('id', journey_id).single();
        if (jErr || !journey || journey.deleted_at) {
          return new Response(JSON.stringify({ error: 'Journey not found' }), {
            status: 404, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
          });
        }
        const isMarketingJourney = MARKETING_SEGMENT_TYPES.has(journey.segment_type);
        const isInstLeadsJourney = journey.segment_type === INST_LEADS_SEGMENT_TYPE;
        const enrollmentsTable = isMarketingJourney ? 'marketing_journey_enrollments' : isInstLeadsJourney ? 'inst_leads_journey_enrollments' : 'journey_enrollments';
        const excludedTable = isMarketingJourney ? 'marketing_journey_excluded_contacts' : isInstLeadsJourney ? 'inst_leads_journey_excluded_contacts' : 'journey_excluded_contacts';
        const audienceKey = isMarketingJourney ? 'contact_id' : isInstLeadsJourney ? 'lead_id' : 'retailer_id';

        // Campaign window. A campaign whose end date has passed can't be published
        // (it would be completed on the very next sweep); a future start date parks
        // the journey as 'scheduled' and the process-journeys sweep promotes it.
        const publishNowMs = Date.now();
        if (journey.end_date && new Date(journey.end_date).getTime() <= publishNowMs) {
          return new Response(JSON.stringify({ error: 'This campaign\'s end date has passed. Edit the dates before publishing.' }), {
            status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
          });
        }
        const campaignStartMs = journey.start_date ? new Date(journey.start_date).getTime() : null;
        const isFutureStart = campaignStartMs !== null && campaignStartMs > publishNowMs;

        if (reentry) {
          // Scheduled re-fire / manual re-run: clear in-flight enrollments so
          // everyone who still matches the audience goes through the journey again.
          await supabase.from(enrollmentsTable).delete().eq('journey_id', journey_id).neq('status', 'completed');
        }
        const nodes = journey.canvas_data?.nodes;
        const edges = journey.canvas_data?.edges || [];
        const steps = journey.canvas_data?.steps || [];
        const isGraph = Array.isArray(nodes) && nodes.length > 0;
        if (!isGraph && steps.length === 0) {
          return new Response(JSON.stringify({ error: 'Journey has no steps' }), {
            status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
          });
        }

        // Meta Ad nodes replace whatever Custom Audience their chosen Ad Set currently has
        // the first time they're linked (see create_journey_audience) — a one-way, Meta-side
        // side effect. Require the node's confirmation checkbox before that first link, so
        // nothing below (enrollment or the linking itself) runs without it. Already-linked
        // nodes are exempt — relinking never happens again, so re-confirming on every
        // pause/resume would be pure friction.
        if (isGraph) {
          const metaAdNodesToCheck = nodes.filter((n: any) => n.type === 'meta_ad' && n.data?.ad_set_row_id);
          if (metaAdNodesToCheck.length > 0) {
            const { data: existingLinks } = await supabase.from('journey_meta_ad_links')
              .select('node_id, meta_custom_audience_row_id').eq('journey_id', journey_id);
            // A link without an audience was made while pushing was switched off; the audience is still to be replaced.
            const linkedNodeIds = new Set((existingLinks || []).filter((l: any) => l.meta_custom_audience_row_id).map((l: any) => l.node_id));
            const unconfirmed = metaAdNodesToCheck.filter((n: any) => !n.data?.skip_audience_push && !linkedNodeIds.has(n.id) && n.data?.audience_replace_confirmed !== true);
            if (unconfirmed.length > 0) {
              const names = unconfirmed.map((n: any) => n.data?.ad_set_name || 'Meta Ad').join(', ');
              return new Response(JSON.stringify({ error: `Confirm the audience-replacement checkbox on the Meta Ad node(s) before activating: ${names}.` }), {
                status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
              });
            }
          }
        }

        let startNodeId: string | null = null;
        let startFireAt = new Date().toISOString();
        if (isGraph) {
          startNodeId = entryBranches(nodes, edges).start;
          startFireAt = nextFireAtForNode(startNodeId, nodes);
        } else {
          startNodeId = steps[0].id;
        }
        if (isFutureStart && campaignStartMs !== null) {
          // Delays count from the campaign start, not from the moment of publishing.
          startFireAt = new Date(new Date(startFireAt).getTime() + (campaignStartMs - publishNowMs)).toISOString();
        }

        const { data: excluded } = await supabase.from(excludedTable).select(audienceKey).eq('journey_id', journey_id);
        const excludedIds = new Set((excluded || []).map((e: any) => e[audienceKey]));
        const { data: alreadyEnrolled } = await supabase.from(enrollmentsTable).select(audienceKey).eq('journey_id', journey_id);
        const enrolledIds = new Set((alreadyEnrolled || []).map((e: any) => e[audienceKey]));

        let candidateIds: string[];
        if (isMarketingJourney) {
          const listViewId = journey.filters?.list_view_id;
          if (!listViewId) {
            return new Response(JSON.stringify({ error: 'This journey has no List View selected as its audience' }), {
              status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
            });
          }
          const { databaseType, filters: lvFilters } = await resolveMarketingListView(supabase, listViewId);
          candidateIds = await matchingMarketingContactIds(supabase, databaseType, lvFilters, listViewId);
        } else if (isInstLeadsJourney) {
          candidateIds = await matchingInstLeadIds(supabase, journey.filters?.conditions || []);
        } else {
          candidateIds = await matchingRetailerIds(supabase, journey.filters || {});
        }
        const toEnroll = candidateIds.filter((id) => !excludedIds.has(id) && !enrolledIds.has(id));

        if (toEnroll.length > 0 && startNodeId) {
          const rows = toEnroll.map((id) => ({
            journey_id,
            [audienceKey]: id,
            current_node_id: startNodeId,
            status: 'active',
            next_fire_at: startFireAt,
          }));
          const { error: insErr } = await supabase.from(enrollmentsTable).insert(rows);
          if (insErr) {
            return new Response(JSON.stringify({ error: insErr.message }), {
              status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
            });
          }
        } else if (toEnroll.length > 0 && !startNodeId) {
          // Entry node has no outgoing connection — dead end, nothing to enroll into.
          const rows = toEnroll.map((id) => ({
            journey_id, [audienceKey]: id, current_node_id: 'entry', status: 'completed', next_fire_at: new Date().toISOString(),
          }));
          await supabase.from(enrollmentsTable).insert(rows);
        }

        const metaWarnings: string[] = [];

        // Meta Ad nodes: create (idempotently) the Custom Audience each one feeds and
        // link it to the chosen Ad Set, before anyone can reach the node. Best-effort —
        // a Meta-side failure here must never block the journey from publishing; a node
        // without a working link just logs+skips the push at sweep time (process-journeys).
        if (isGraph) {
          const metaAdNodes = nodes.filter((n: any) => n.type === 'meta_ad' && n.data?.ad_set_row_id);
          for (const node of metaAdNodes) {
            // "Don't push contacts": leave the ad set's audience alone, but still link the step to the
            // ad set so the journey's schedule, budget, pause and spend keep working.
            if (node.data?.skip_audience_push) {
              const { data: link } = await supabase.from('journey_meta_ad_links')
                .select('id').eq('journey_id', journey_id).eq('node_id', node.id).maybeSingle();
              if (!link) {
                const { error: linkError } = await supabase.from('journey_meta_ad_links')
                  .insert({ journey_id, node_id: node.id, meta_ad_set_row_id: node.data.ad_set_row_id });
                if (linkError) metaWarnings.push(`${node.data?.ad_set_name || 'Meta Ad'}: pausing this journey will not pause the ad set (${linkError.message}).`);
              }
              continue;
            }
            try {
              const resp = await fetch(`${supabaseUrl}/functions/v1/meta-api`, {
                method: 'POST',
                headers: { Authorization: authHeader, 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  action: 'create_journey_audience',
                  journey_id, node_id: node.id,
                  name: `${journey.name} — ${node.data?.ad_set_name || 'Meta Ad'}`,
                  ad_set_row_id: node.data.ad_set_row_id,
                }),
              });
              if (!resp.ok) {
                const errBody = await resp.json().catch(() => ({}));
                console.error(`publish: create_journey_audience failed for node ${node.id}:`, errBody?.error || resp.status);
              }
            } catch (e) {
              console.error(`publish: create_journey_audience request failed for node ${node.id}:`, e);
            }
          }
        }

        // Meta Ad nodes: apply each node's schedule to its Ad Set, and resume any Ad Set that
        // pausing this journey paused (never one that was paused for another reason).
        let metaSchedule: Awaited<ReturnType<typeof applyMetaAdSchedules>> = [];
        let metaResumed = 0;
        if (isGraph) {
          metaSchedule = await applyMetaAdSchedules(supabase, supabaseUrl, authHeader, journey);
          if (!isFutureStart) {
            const { data: pausedLinks } = await supabase.from('journey_meta_ad_links')
              .select('id, meta_ad_set_row_id').eq('journey_id', journey_id).eq('paused_by_journey', true);
            for (const link of pausedLinks || []) {
              const r = await callMetaApi(supabaseUrl, authHeader, { action: 'ad_sets_resume', ad_set_id: link.meta_ad_set_row_id });
              if (r.ok) {
                await supabase.from('journey_meta_ad_links').update({ paused_by_journey: false, last_error: null }).eq('id', link.id);
                metaResumed++;
              } else {
                await supabase.from('journey_meta_ad_links').update({ last_error: `Could not resume the ad set: ${r.error}` }).eq('id', link.id);
              }
            }
          }
        }

        await supabase.from('journeys').update({ status: isFutureStart ? 'scheduled' : 'active' }).eq('id', journey_id);

        // Real-time kick: nudge process-journeys immediately instead of waiting
        // for the next 5-minute cron tick, so "send immediately" steps go out now.
        // (Not for a scheduled campaign: nothing is due until its start date.)
        if (!isFutureStart && toEnroll.length > 0) {
          const kick = fetch(`${supabaseUrl}/functions/v1/process-journeys`, {
            method: 'POST',
            headers: { Authorization: authHeader, 'Content-Type': 'application/json' },
          }).catch(() => {});
          // @ts-ignore — available in the Supabase Edge Runtime
          if (typeof EdgeRuntime !== 'undefined') EdgeRuntime.waitUntil(kick);
        }

        return new Response(JSON.stringify({
          success: true, newly_enrolled: toEnroll.length,
          scheduled: isFutureStart, start_date: isFutureStart ? journey.start_date : null,
          meta_ad_schedule: metaSchedule, meta_ad_sets_resumed: metaResumed, meta_warnings: metaWarnings,
          branch_warning: isGraph && entryBranches(nodes, edges).ignored.length > 0
            ? 'Only one message path can start at Entry. The other steps connected directly to Entry will not run.' : null,
        }), {
          headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        });
      }

      // A scheduled campaign can go back to draft any time before it starts.
      if (action === 'revert-to-draft') {
        const { journey_id } = body;
        if (!journey_id) {
          return new Response(JSON.stringify({ error: 'journey_id is required' }), {
            status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
          });
        }
        const { data: j } = await supabase.from('journeys').select('status, segment_type, deleted_at').eq('id', journey_id).maybeSingle();
        if (!j || j.deleted_at) {
          return new Response(JSON.stringify({ error: 'Journey not found' }), {
            status: 404, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
          });
        }
        if (j.status !== 'scheduled') {
          return new Response(JSON.stringify({ error: 'Only a scheduled campaign can be moved back to draft' }), {
            status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
          });
        }
        const table = MARKETING_SEGMENT_TYPES.has(j.segment_type) ? 'marketing_journey_enrollments' : j.segment_type === INST_LEADS_SEGMENT_TYPE ? 'inst_leads_journey_enrollments' : 'journey_enrollments';
        // Drop the audience snapshot taken at scheduling time; publishing again re-resolves it.
        await supabase.from(table).delete().eq('journey_id', journey_id).neq('status', 'completed');
        const { error } = await supabase.from('journeys').update({ status: 'draft' }).eq('id', journey_id).eq('status', 'scheduled');
        if (error) {
          return new Response(JSON.stringify({ error: error.message }), {
            status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
          });
        }
        return new Response(JSON.stringify({ success: true }), { headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
      }

      if (action === 'pause' || action === 'archive') {
        const { journey_id } = body;
        const status = action === 'pause' ? 'paused' : 'archived';
        const { error } = await supabase.from('journeys').update({ status }).eq('id', journey_id).is('deleted_at', null);
        if (error) {
          return new Response(JSON.stringify({ error: error.message }), {
            status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
          });
        }
        // Pausing a journey also pauses the Meta Ad Sets its Meta Ad nodes feed (only ones currently active),
        // remembering that we did so, so resuming the journey resumes exactly those.
        let metaPaused = 0;
        const metaPauseErrors: string[] = [];
        if (action === 'pause') {
          const { data: links } = await supabase.from('journey_meta_ad_links').select('id, meta_ad_set_row_id').eq('journey_id', journey_id);
          const setIds = (links || []).map((l: { meta_ad_set_row_id: string }) => l.meta_ad_set_row_id);
          const { data: liveSets } = setIds.length > 0
            ? await supabase.from('meta_ad_sets').select('id, status').in('id', setIds)
            : { data: [] as Array<{ id: string; status: string }> };
          const activeSets = new Set((liveSets || []).filter((s: { status: string }) => s.status === 'active').map((s: { id: string }) => s.id));
          for (const link of links || []) {
            if (!activeSets.has(link.meta_ad_set_row_id)) continue;
            const r = await callMetaApi(supabaseUrl, authHeader, { action: 'ad_sets_pause', ad_set_id: link.meta_ad_set_row_id });
            if (r.ok) {
              await supabase.from('journey_meta_ad_links').update({ paused_by_journey: true, last_error: null }).eq('id', link.id);
              metaPaused++;
            } else {
              metaPauseErrors.push(r.error ?? 'Could not pause the Meta ad set');
              await supabase.from('journey_meta_ad_links').update({ last_error: `Could not pause the ad set: ${r.error}` }).eq('id', link.id);
            }
          }
        }
        return new Response(JSON.stringify({ success: true, meta_paused: metaPaused, meta_pause_errors: metaPauseErrors }), { headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
      }

      // Refresh (and cache) the Meta spend of each Ad Set linked to this journey's Meta Ad nodes.
      if (action === 'refresh-meta-spend') {
        const { journey_id, force } = body;
        const { data: links } = await supabase.from('journey_meta_ad_links')
          .select('id, node_id, meta_ad_set_row_id, spend_amount, spend_synced_at').eq('journey_id', journey_id);
        const list = links || [];
        const freshMs = 5 * 60 * 1000;
        const stale = list.filter((l: any) => force === true || !l.spend_synced_at || Date.now() - new Date(l.spend_synced_at).getTime() > freshMs);
        if (stale.length > 0) {
          const r = await callMetaApi(supabaseUrl, authHeader, { action: 'ad_sets_spend', ad_set_ids: stale.map((l: any) => l.meta_ad_set_row_id) });
          if (r.ok) {
            for (const l of stale) {
              const value = r.body?.spend?.[l.meta_ad_set_row_id];
              if (typeof value === 'number') {
                await supabase.from('journey_meta_ad_links').update({ spend_amount: value, spend_synced_at: new Date().toISOString() }).eq('id', l.id);
                l.spend_amount = value;
              }
            }
          }
        }
        const total = list.reduce((sum: number, l: any) => sum + (Number(l.spend_amount) || 0), 0);
        return new Response(JSON.stringify({ success: true, spend_total: total, nodes: list.map((l: any) => ({ node_id: l.node_id, spend_amount: l.spend_amount })) }), {
          headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        });
      }

      // Copy a journey as a new draft (no dates, no Meta links, owned by the caller).
      if (action === 'clone') {
        const { journey_id } = body;
        const { data: src } = await supabase.from('journeys').select('*').eq('id', journey_id).is('deleted_at', null).maybeSingle();
        if (!src) {
          return new Response(JSON.stringify({ error: 'Journey not found' }), {
            status: 404, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
          });
        }
        const canvas = JSON.parse(JSON.stringify(src.canvas_data ?? {}));
        if (Array.isArray(canvas.nodes)) {
          canvas.nodes = canvas.nodes.map((n: any) => (n.type === 'meta_ad' ? { ...n, data: { ...n.data, audience_replace_confirmed: false } } : n));
        }
        const { data: copy, error: cloneError } = await supabase.from('journeys').insert({
          name: `${src.name} (copy)`.slice(0, 200),
          segment_type: src.segment_type,
          filters: src.filters,
          canvas_data: canvas,
          objective: src.objective,
          description: src.description,
          budget_cap: src.budget_cap,
          expected_revenue: src.expected_revenue,
          expected_response_pct: src.expected_response_pct,
          status: 'draft',
          created_by: user.id,
          owner_id: user.id,
        }).select().single();
        if (cloneError) {
          return new Response(JSON.stringify({ error: cloneError.message }), {
            status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
          });
        }
        return new Response(JSON.stringify(copy), { status: 201, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
      }

      // Re-apply one Meta Ad node's schedule to its Ad Set (button on the node panel).
      if (action === 'apply-meta-ad-schedule') {
        const { journey_id, node_id } = body;
        const { data: j } = await supabase.from('journeys').select('*').eq('id', journey_id).is('deleted_at', null).maybeSingle();
        if (!j || !node_id) {
          return new Response(JSON.stringify({ error: 'journey_id and node_id are required' }), {
            status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
          });
        }
        const { data: link } = await supabase.from('journey_meta_ad_links').select('id').eq('journey_id', journey_id).eq('node_id', node_id).maybeSingle();
        if (!link) {
          return new Response(JSON.stringify({ error: 'Publish the journey first so this node is linked to its ad set.' }), {
            status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
          });
        }
        const results = await applyMetaAdSchedules(supabase, supabaseUrl, authHeader, j, node_id);
        return new Response(JSON.stringify({ success: true, results }), { headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
      }

      if (action === 'schedule') {
        const { journey_id, schedule_type, start_at, recurrence_rule, timezone } = body;
        if (!journey_id || !start_at) {
          return new Response(JSON.stringify({ error: 'journey_id and start_at are required' }), {
            status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
          });
        }
        const { data: activeJourney } = await supabase.from('journeys').select('id').eq('id', journey_id).is('deleted_at', null).maybeSingle();
        if (!activeJourney) {
          return new Response(JSON.stringify({ error: 'Journey not found' }), {
            status: 404, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
          });
        }
        await supabase.from('journey_schedules').delete().eq('journey_id', journey_id);
        const { data, error } = await supabase.from('journey_schedules').insert({
          journey_id,
          schedule_type: schedule_type || 'one_time',
          start_at,
          recurrence_rule: recurrence_rule || null,
          timezone: timezone || 'Asia/Kolkata',
          next_run_at: start_at,
        }).select().single();
        if (error) {
          return new Response(JSON.stringify({ error: error.message }), {
            status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
          });
        }
        return new Response(JSON.stringify(data), { headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
      }

      if (action === 'unschedule') {
        const { journey_id } = body;
        const { error } = await supabase.from('journey_schedules').delete().eq('journey_id', journey_id);
        if (error) {
          return new Response(JSON.stringify({ error: error.message }), {
            status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
          });
        }
        return new Response(JSON.stringify({ success: true }), { headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
      }

      if (action === 'submit-approval' || action === 'approve' || action === 'reject') {
        const { journey_id, notes } = body;
        if (!journey_id) {
          return new Response(JSON.stringify({ error: 'journey_id is required' }), {
            status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
          });
        }
        const updates: Record<string, unknown> = action === 'submit-approval'
          ? { approval_status: 'pending' }
          : action === 'approve'
          ? { approval_status: 'approved', approved_by: user.id, approved_at: new Date().toISOString(), approval_notes: notes || null }
          : { approval_status: 'rejected', approval_notes: notes || null };
        const { error } = await supabase.from('journeys').update(updates).eq('id', journey_id).is('deleted_at', null);
        if (error) {
          return new Response(JSON.stringify({ error: error.message }), {
            status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
          });
        }
        return new Response(JSON.stringify({ success: true }), { headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
      }

      if (action === 'exclude') {
        const { journey_id, retailer_id, contact_id, lead_id, reason } = body;
        if (!journey_id || (!retailer_id && !contact_id && !lead_id)) {
          return new Response(JSON.stringify({ error: 'journey_id and retailer_id, contact_id or lead_id are required' }), {
            status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
          });
        }
        if (lead_id) {
          const { error } = await supabase.from('inst_leads_journey_excluded_contacts')
            .upsert({ journey_id, lead_id, reason: reason || null }, { onConflict: 'journey_id,lead_id' });
          if (error) {
            return new Response(JSON.stringify({ error: error.message }), {
              status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
            });
          }
          await supabase.from('inst_leads_journey_enrollments').update({ status: 'excluded' })
            .eq('journey_id', journey_id).eq('lead_id', lead_id).neq('status', 'completed');
          return new Response(JSON.stringify({ success: true }), { headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
        }
        if (contact_id) {
          const { error } = await supabase.from('marketing_journey_excluded_contacts')
            .upsert({ journey_id, contact_id, reason: reason || null }, { onConflict: 'journey_id,contact_id' });
          if (error) {
            return new Response(JSON.stringify({ error: error.message }), {
              status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
            });
          }
          await supabase.from('marketing_journey_enrollments').update({ status: 'excluded' })
            .eq('journey_id', journey_id).eq('contact_id', contact_id).neq('status', 'completed');
          return new Response(JSON.stringify({ success: true }), { headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
        }
        const { error } = await supabase.from('journey_excluded_contacts')
          .upsert({ journey_id, retailer_id, reason: reason || null }, { onConflict: 'journey_id,retailer_id' });
        if (error) {
          return new Response(JSON.stringify({ error: error.message }), {
            status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
          });
        }
        await supabase.from('journey_enrollments').update({ status: 'excluded' })
          .eq('journey_id', journey_id).eq('retailer_id', retailer_id).neq('status', 'completed');
        return new Response(JSON.stringify({ success: true }), { headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
      }

      if (action === 'save-cost-settings') {
        const { journey_id, whatsapp_cost_per_message } = body;
        if (!journey_id) {
          return new Response(JSON.stringify({ error: 'journey_id is required' }), {
            status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
          });
        }
        await supabase.from('journey_cost_settings').delete().eq('journey_id', journey_id);
        const { data, error } = await supabase.from('journey_cost_settings').insert({
          journey_id, whatsapp_cost_per_message: whatsapp_cost_per_message || 0,
        }).select().single();
        if (error) {
          return new Response(JSON.stringify({ error: error.message }), {
            status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
          });
        }
        return new Response(JSON.stringify(data), { headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
      }

      if (action === 'unexclude') {
        const { journey_id, retailer_id, contact_id, lead_id } = body;
        if (lead_id) {
          const { error } = await supabase.from('inst_leads_journey_excluded_contacts').delete()
            .eq('journey_id', journey_id).eq('lead_id', lead_id);
          if (error) {
            return new Response(JSON.stringify({ error: error.message }), {
              status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
            });
          }
          return new Response(JSON.stringify({ success: true }), { headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
        }
        if (contact_id) {
          const { error } = await supabase.from('marketing_journey_excluded_contacts').delete()
            .eq('journey_id', journey_id).eq('contact_id', contact_id);
          if (error) {
            return new Response(JSON.stringify({ error: error.message }), {
              status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
            });
          }
          return new Response(JSON.stringify({ success: true }), { headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
        }
        const { error } = await supabase.from('journey_excluded_contacts').delete()
          .eq('journey_id', journey_id).eq('retailer_id', retailer_id);
        if (error) {
          return new Response(JSON.stringify({ error: error.message }), {
            status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
          });
        }
        return new Response(JSON.stringify({ success: true }), { headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
      }

      if (action === 'list-deleted') {
        const { data, error } = await supabase
          .from('journeys').select('id, name, status, deleted_at')
          .not('deleted_at', 'is', null).order('deleted_at', { ascending: false });
        if (error) {
          return new Response(JSON.stringify({ error: error.message }), {
            status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
          });
        }
        return new Response(JSON.stringify(data), { headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
      }

      if (action === 'restore') {
        const { journey_id } = body;
        if (!journey_id) {
          return new Response(JSON.stringify({ error: 'journey_id is required' }), {
            status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
          });
        }
        const { data, error } = await supabase.from('journeys')
          .update({ deleted_at: null, deleted_by: null })
          .eq('id', journey_id).not('deleted_at', 'is', null).select().maybeSingle();
        if (error) {
          return new Response(JSON.stringify({ error: error.message }), {
            status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
          });
        }
        if (!data) {
          return new Response(JSON.stringify({ error: 'Journey not found in trash' }), {
            status: 404, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
          });
        }
        return new Response(JSON.stringify(data), { headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
      }

      if (action === 'permanent-delete') {
        const { journey_id } = body;
        if (!journey_id) {
          return new Response(JSON.stringify({ error: 'journey_id is required' }), {
            status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
          });
        }
        const { data: isAdmin } = await supabase.rpc('is_system_admin', { _user_id: user.id });
        if (!isAdmin) {
          return new Response(JSON.stringify({ error: 'Only an admin can permanently delete a journey' }), {
            status: 403, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
          });
        }
        const { data: trashed } = await supabase.from('journeys').select('id').eq('id', journey_id).not('deleted_at', 'is', null).maybeSingle();
        if (!trashed) {
          return new Response(JSON.stringify({ error: 'Journey not found in trash' }), {
            status: 404, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
          });
        }
        const { error } = await supabase.from('journeys').delete().eq('id', journey_id);
        if (error) {
          return new Response(JSON.stringify({ error: error.message }), {
            status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
          });
        }
        return new Response(JSON.stringify({ success: true }), { headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
      }

      return new Response(JSON.stringify({ error: `Unknown action: ${action}` }), {
        status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    return new Response(JSON.stringify({ error: 'Method not allowed' }), {
      status: 405, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  } catch (error) {
    console.error('Error:', error);
    return new Response(JSON.stringify({ error: error instanceof Error ? error.message : 'Unknown error' }), {
      status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }
});
