// Shared types for the Agentic Marketing frontend — mirrors the edge function's
// own agentic-marketing-objects.ts shapes so the UI and server always agree on
// what a condition/plan looks like. Ported from staging-quickapp, with a
// MetaCampaignPlan kind added for this repo's Meta-campaign hand-off (see
// supabase/functions/agentic-marketing/index.ts's planMetaCampaign).

export type AgentFieldType = "text" | "picklist" | "number" | "date";

export interface AgentFieldDef {
  key: string;
  label: string;
  type: AgentFieldType;
  operators: string[];
  picklistValues?: string[];
}

export interface AgentCondition {
  field: string;
  operator: string;
  value?: string;
  value2?: string;
  values?: string[];
}

export type AgentObjectKey = "retailers" | "distributors" | "event_leads" | "leads";

export const OBJECT_LABELS: Record<AgentObjectKey, string> = {
  retailers: "Retailers",
  distributors: "Distributor",
  event_leads: "Event",
  leads: "Institutional",
};

// Matches Leads Management's CATEGORY_META colors exactly for distributors/event_leads/leads
// (MarketingContactsTab.tsx) so the same audience reads as the same color in both places.
export const OBJECT_COLORS: Record<AgentObjectKey, string> = {
  retailers: "bg-rose-100 text-rose-700",
  distributors: "bg-teal-100 text-teal-700",
  event_leads: "bg-amber-100 text-amber-700",
  leads: "bg-indigo-100 text-indigo-700",
};

export interface AgentCheck {
  level: "ok" | "warn" | "bad" | "info";
  message: string;
}

export interface JourneyPlan {
  kind: "journey";
  object: AgentObjectKey;
  template: { id: string; name: string; category: string; status: string; body: string } | null;
  template_name: string;
  start_iso: string;
  start_label: string;
  matching: number;
  sample: string[];
  cost_estimate: number;
  journey_name: string;
  filters_text: string[];
  checks: AgentCheck[];
  blocked: boolean;
  needs_second_confirmation: boolean;
  followups?: string[];
}

export interface QuestionPlan {
  kind: "question";
  question: string;
  meta_options?: string[];
}

export interface TemplatePlan {
  kind: "template";
  name: string;
  category: "UTILITY" | "MARKETING" | "AUTHENTICATION";
  language: string;
  body: string;
  content_type: "text" | "media";
  media_url: string | null;
  checks: AgentCheck[];
  blocked: boolean;
  followups?: string[];
}

// Mirrors meta-agent's own AgentPlan shape (supabase/functions/meta-agent/plan.ts) — this
// feature never re-derives it, just displays whatever meta-agent's chat action returned.
export interface MetaCampaignDraft {
  name: string;
  objective: "traffic" | "leads" | "awareness";
  budget: number;
  budget_type: "daily" | "lifetime";
  start?: string;
  end?: string;
  age_min: number;
  age_max: number;
  genders: number[];
  regions: Array<{ key: string; name: string }>;
  platforms: Array<"facebook" | "instagram">;
  website?: string;
  lead_form_id?: string;
  audience_id?: string;
  text: string;
  headline: string;
  description?: string;
  cta: string;
  reasoning?: string;
}

export interface MetaCampaignAssets {
  account: { id: string; name: string; currency: string };
  page: { id: string; name: string; website?: string };
  instagram: { id: string; username: string } | null;
  lead_forms: Array<{ id: string; name: string }>;
  customer_lists: Array<{ id: string; name: string; people: number }>;
  problems?: string[];
}

export interface MetaCampaignPlan {
  kind: "meta_campaign";
  meta_agent_run_id: string;
  campaign_plan: MetaCampaignDraft;
  assets: MetaCampaignAssets | null;
  media: { media_path: string; media_kind: "image" | "video"; thumbnail_path?: string } | null;
  category: string;
  reply?: string | null;
  checks: AgentCheck[];
  blocked: boolean;
  followups?: string[];
}

export type AgentPlan = JourneyPlan | QuestionPlan | TemplatePlan | MetaCampaignPlan;

export interface ToolCallLogEntry {
  name: string;
  args: Record<string, unknown>;
  result?: unknown;
  error?: string;
}

export interface PlanResponse {
  run_id: string;
  plan: AgentPlan;
  tool_calls: ToolCallLogEntry[];
}

export type ApproveResponse =
  | { ok: true; kind: "journey"; journey_id: string }
  | { ok: true; kind: "template"; template_id: string }
  | { ok: true; kind: "meta_campaign"; campaign_id: string; result: unknown };

export interface AgentSettings {
  audience_cap: number;
  send_window_start: number;
  send_window_end: number;
  ad_spend_cap: number;
  cost_per_message: number;
}

export const DEFAULT_AGENT_SETTINGS: AgentSettings = {
  audience_cap: 1000,
  send_window_start: 9,
  send_window_end: 21,
  ad_spend_cap: 1500,
  cost_per_message: 0.85,
};

export function describeCondition(fields: AgentFieldDef[], c: AgentCondition): string {
  const label = fields.find((f) => f.key === c.field)?.label ?? c.field;
  const vals = c.values?.length ? c.values.join(" or ") : c.value;
  const rng = c.value2 ? ` and ${c.value2}` : "";
  return `${label} ${c.operator.replace(/_/g, " ")} ${vals ?? ""}${rng}`.trim();
}

export function formatIstStart(startIso: string): string {
  const m = startIso.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/);
  if (!m) return startIso;
  const date = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  const weekday = date.toLocaleDateString("en-IN", { weekday: "short", timeZone: "UTC" });
  return `${weekday} ${m[3]}/${m[2]}/${m[1]}, ${m[4]}:${m[5]} IST`;
}
