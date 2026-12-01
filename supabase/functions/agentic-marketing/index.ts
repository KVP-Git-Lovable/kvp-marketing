// Agentic Marketing. A user describes a WhatsApp marketing campaign — or a Meta/Facebook ad
// campaign — in plain words; an AI model (Lovable AI gateway, LOVABLE_API_KEY) turns it into
// tool calls; this function validates every call and stores a plan. Nothing is created until
// an admin approves a stored plan, and even then only a DRAFT journey/template is created —
// still needing the normal Submit for Approval -> Approve -> Publish flow in Journey Builder,
// or (for a Meta campaign) landing paused, exactly like every other path into this app's Meta
// features. This function never activates, publishes, sends or spends on its own.
// Ported from staging-quickapp's agentic-marketing, itself generalized from
// staging-of-skin-clinic's comms-agent over 4 audience objects (Retailers / Distributors /
// Event leads / Leads). Unlike staging-quickapp, this repo already has a working, separate
// "Agentic Meta Campaign" planner (supabase/functions/meta-agent) wired to the connected Meta
// ad account — a Meta-campaign request is handed off to it wholesale (plan via its own `chat`
// action, create via its own `create` action) rather than reimplementing campaign/ad-set/ad
// creation and its validation here.
import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.39.3";
import type { AgentCondition, AgentFieldDef, AgentObjectKey } from "../_shared/agentic-marketing-objects.ts";
import { normalizeCondition, describeCondition, OBJECT_LABELS } from "../_shared/agentic-marketing-objects.ts";
import {
  AgentSettings, DEFAULT_SETTINGS, TemplateInfo, buildJourneyCanvas, buildPlannerPrompt,
  checkJourneyPlan, checkTemplatePlan, parseIstStart, toolDefinitions,
} from "../_shared/agentic-marketing-tools.ts";
import { RETAILER_FIELDS, countRetailers, sampleRetailers, conditionsToRetailerFilters } from "../_shared/agentic-marketing-retailer-fields.ts";
import { DISTRIBUTOR_FIELDS, countDistributors, sampleDistributors, conditionsToDistributorFilters } from "../_shared/agentic-marketing-distributor-fields.ts";
import { EVENT_LEAD_FIELDS, countEventLeads, sampleEventLeads, conditionsToEventLeadFilters } from "../_shared/agentic-marketing-event-lead-fields.ts";
import { LEAD_FIELDS, countLeads, sampleLeads } from "../_shared/agentic-marketing-lead-fields.ts";
import { buildStoredBody, defaultSampleForVariable, extractFriendlyVariables } from "../_shared/agentic-marketing-template-vars.ts";

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

const GATEWAY_URL = "https://ai.gateway.lovable.dev/v1/chat/completions";
const MODEL = "google/gemini-3-flash-preview";
const MAX_ROUNDS = 6;
const MAX_RUNS_PER_HOUR = 20;

// deno-lint-ignore no-explicit-any
type Row = Record<string, any>;

class HttpError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });

/* ------------------------------- object registry ------------------------------- */

interface ObjectHandlers {
  fields: AgentFieldDef[];
  count: (supabase: Row, conditions: AgentCondition[]) => Promise<number>;
  sample: (supabase: Row, conditions: AgentCondition[], limit?: number) => Promise<Array<Row>>;
  nameKey: string; // which sample field to show in the masked preview
  toDraft: (supabase: Row, ctx: { userId: string }, conditions: AgentCondition[], journeyName: string, canvas: Row, scheduleAt: string) => Promise<{ journey_id: string }>;
}

async function createRetailerDraft(supabase: Row, ctx: { userId: string }, conditions: AgentCondition[], name: string, canvas: Row, scheduleAt: string) {
  const filters = conditionsToRetailerFilters(conditions);
  const { data: journey, error: jErr } = await supabase.from('journeys').insert({
    name, segment_type: 'retailers', filters, canvas_data: canvas, status: 'draft', approval_status: 'draft', created_by: ctx.userId,
  }).select('id').single();
  if (jErr) throw new HttpError(500, `Could not create the journey: ${jErr.message}`);
  const { error: sErr } = await supabase.from('journey_schedules').insert({
    journey_id: journey.id, schedule_type: 'one_time', start_at: scheduleAt, timezone: 'Asia/Kolkata', next_run_at: scheduleAt,
  });
  if (sErr) {
    await supabase.from('journeys').delete().eq('id', journey.id);
    throw new HttpError(500, `Could not save the schedule: ${sErr.message}`);
  }
  return { journey_id: journey.id };
}

async function createMarketingContactDraft(databaseType: 'distributor' | 'event', segmentType: string) {
  return async (supabase: Row, ctx: { userId: string }, conditions: AgentCondition[], name: string, canvas: Row, scheduleAt: string) => {
    const filters = databaseType === 'distributor' ? conditionsToDistributorFilters(conditions) : conditionsToEventLeadFilters(conditions);
    const { data: view, error: vErr } = await supabase.from('marketing_contact_list_views').insert({
      name: `Agent: ${name}`.slice(0, 100), database_type: databaseType, filters, created_by: ctx.userId,
    }).select('id').single();
    if (vErr) throw new HttpError(500, `Could not save the audience view: ${vErr.message}`);
    const { data: journey, error: jErr } = await supabase.from('journeys').insert({
      name, segment_type: segmentType, filters: { list_view_id: view.id }, canvas_data: canvas, status: 'draft', approval_status: 'draft', created_by: ctx.userId,
    }).select('id').single();
    if (jErr) {
      await supabase.from('marketing_contact_list_views').delete().eq('id', view.id);
      throw new HttpError(500, `Could not create the journey: ${jErr.message}`);
    }
    const { error: sErr } = await supabase.from('journey_schedules').insert({
      journey_id: journey.id, schedule_type: 'one_time', start_at: scheduleAt, timezone: 'Asia/Kolkata', next_run_at: scheduleAt,
    });
    if (sErr) {
      await supabase.from('journeys').delete().eq('id', journey.id);
      await supabase.from('marketing_contact_list_views').delete().eq('id', view.id);
      throw new HttpError(500, `Could not save the schedule: ${sErr.message}`);
    }
    return { journey_id: journey.id };
  };
}

async function createLeadDraft(supabase: Row, ctx: { userId: string }, conditions: AgentCondition[], name: string, canvas: Row, scheduleAt: string) {
  const { data: journey, error: jErr } = await supabase.from('journeys').insert({
    name, segment_type: 'inst_leads', filters: { conditions }, canvas_data: canvas, status: 'draft', approval_status: 'draft', created_by: ctx.userId,
  }).select('id').single();
  if (jErr) throw new HttpError(500, `Could not create the journey: ${jErr.message}`);
  const { error: sErr } = await supabase.from('journey_schedules').insert({
    journey_id: journey.id, schedule_type: 'one_time', start_at: scheduleAt, timezone: 'Asia/Kolkata', next_run_at: scheduleAt,
  });
  if (sErr) {
    await supabase.from('journeys').delete().eq('id', journey.id);
    throw new HttpError(500, `Could not save the schedule: ${sErr.message}`);
  }
  return { journey_id: journey.id };
}

const OBJECTS: Record<AgentObjectKey, ObjectHandlers> = {
  retailers: { fields: RETAILER_FIELDS, count: countRetailers, sample: sampleRetailers, nameKey: 'name', toDraft: createRetailerDraft },
  distributors: { fields: DISTRIBUTOR_FIELDS, count: countDistributors, sample: sampleDistributors, nameKey: 'name', toDraft: await createMarketingContactDraft('distributor', 'marketing_distributor') },
  event_leads: { fields: EVENT_LEAD_FIELDS, count: countEventLeads, sample: sampleEventLeads, nameKey: 'name', toDraft: await createMarketingContactDraft('event', 'marketing_event') },
  leads: { fields: LEAD_FIELDS, count: countLeads, sample: sampleLeads, nameKey: 'lead_name', toDraft: createLeadDraft },
};

function objectOf(raw: unknown): AgentObjectKey {
  const o = String(raw ?? '');
  if (o === 'retailers' || o === 'distributors' || o === 'event_leads' || o === 'leads') return o;
  throw new HttpError(400, `Unknown object "${o}"`);
}

/* ------------------------------- settings / templates ------------------------------- */

async function loadSettings(db: Row): Promise<AgentSettings> {
  const { data } = await db.from("agentic_marketing_settings").select("*").limit(1).maybeSingle();
  return {
    audience_cap: Number(data?.audience_cap ?? DEFAULT_SETTINGS.audience_cap),
    send_window_start: Number(data?.send_window_start ?? DEFAULT_SETTINGS.send_window_start),
    send_window_end: Number(data?.send_window_end ?? DEFAULT_SETTINGS.send_window_end),
    ad_spend_cap: Number(data?.ad_spend_cap ?? DEFAULT_SETTINGS.ad_spend_cap),
    cost_per_message: Number(data?.cost_per_message ?? DEFAULT_SETTINGS.cost_per_message),
  };
}

async function loadTemplates(db: Row): Promise<TemplateInfo[]> {
  const { data, error } = await db.from("whatsapp_templates")
    .select("id, name, status, category, body, twilio_content_sid, twilio_required_variables").order("name").limit(500);
  if (error) throw new HttpError(500, `Could not load templates: ${error.message}`);
  return (data ?? []).map((t: Row) => ({
    id: t.id, name: t.name, status: t.status, category: t.category, body: t.body ?? "",
    twilioContentSid: t.twilio_content_sid ?? null, requiredVariables: Array.isArray(t.twilio_required_variables) ? t.twilio_required_variables : [],
  }));
}

const maskedSample = (rows: Row[], nameKey: string) =>
  rows.slice(0, 4).map((r) => `${String(r[nameKey] ?? "").trim() || "Record"} ••••${String(r.phone ?? "").replace(/\D/g, "").slice(-4)}`);

/* ------------------------------- AI gateway ------------------------------- */

async function callGateway(messages: Row[], tools: unknown[]): Promise<Row> {
  const key = Deno.env.get("LOVABLE_API_KEY");
  if (!key) throw new HttpError(500, "LOVABLE_API_KEY is not configured");
  const resp = await fetch(GATEWAY_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
    body: JSON.stringify({ model: MODEL, messages, tools, tool_choice: "auto" }),
  });
  if (!resp.ok) {
    if (resp.status === 429) throw new HttpError(429, "The AI service is busy. Please try again shortly.");
    if (resp.status === 402) throw new HttpError(402, "AI credits are exhausted. Add credits to continue.");
    throw new HttpError(502, `AI gateway error: ${resp.status}`);
  }
  const body = await resp.json();
  const msg = body?.choices?.[0]?.message;
  if (!msg) throw new HttpError(502, "The AI service returned an empty answer");
  return msg;
}

/* ------------------------------- Meta campaign hand-off ------------------------------- */

interface MetaCampaignMedia { media_path: string; media_kind: 'image' | 'video'; thumbnail_path?: string }

/** Forwards a Meta-campaign-shaped request to this repo's own "Agentic Meta Campaign" planner
 *  (meta-agent), which already knows the connected ad account, Page, lead forms and customer
 *  lists, and already validates everything (budget ceilings, CTAs, regions, Instagram
 *  availability...) via its own plan.ts. This function never duplicates that validation —
 *  it only relays the request and shapes whatever comes back into this feature's plan shape. */
async function planMetaCampaign(authHeader: string, brief: string, media: MetaCampaignMedia | null): Promise<Row> {
  const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
  const metaAgentRunId = crypto.randomUUID();
  const messages = [{ role: "user", content: brief }];
  let resp: Response;
  try {
    resp = await fetch(`${supabaseUrl}/functions/v1/meta-agent`, {
      method: "POST",
      headers: { Authorization: authHeader, "Content-Type": "application/json" },
      body: JSON.stringify({ action: "chat", run_id: metaAgentRunId, messages, ...(media ? { media } : {}) }),
    });
  } catch (e) {
    return { kind: "question", question: `The Meta campaign planner could not be reached: ${e instanceof Error ? e.message : String(e)}` };
  }
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok || data.error) {
    return { kind: "question", question: String(data.error || "The Meta campaign planner could not understand that request. Add more detail (objective, budget, audience, dates) and try again.") };
  }
  if (!data.plan) {
    // meta-agent asked a clarifying question instead of proposing a plan.
    return { kind: "question", question: String(data.reply || "The Meta campaign planner needs more detail. Add the missing information and try again."), meta_options: Array.isArray(data.options) ? data.options.slice(0, 8) : [] };
  }
  const checks: Row[] = [{ level: "ok", message: "Validated by the Meta campaign planner against your connected ad account; re-checked again at approval." }];
  if (!media) checks.push({ level: "bad", message: "Attach an image or video for the ad creative before approving — Meta requires one for every ad." });
  else checks.push({ level: "ok", message: "The attached file will be used as the ad's creative." });
  return {
    kind: "meta_campaign",
    meta_agent_run_id: metaAgentRunId,
    meta_messages: messages,
    campaign_plan: data.plan,
    assets: data.assets ?? null,
    media,
    category: "NONE",
    reply: data.reply ?? null,
    checks,
    blocked: !media,
  };
}

/** Re-sends the (unchanged) plan to meta-agent's own `create` action, which re-validates it
 *  against live data and only then creates the campaign/ad set/ad, paused, on Meta. */
async function approveMetaCampaignAction(db: Row, ctx: { userId: string }, run: Row, plan: Row, authHeader: string) {
  if (!plan.media) throw new HttpError(400, "Attach an image or video for the ad creative before approving.");
  const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
  const campaignId = crypto.randomUUID();
  const resp = await fetch(`${supabaseUrl}/functions/v1/meta-agent`, {
    method: "POST",
    headers: { Authorization: authHeader, "Content-Type": "application/json" },
    body: JSON.stringify({
      action: "create", run_id: plan.meta_agent_run_id, campaign_id: campaignId,
      plan: plan.campaign_plan, media: plan.media, messages: Array.isArray(plan.meta_messages) && plan.meta_messages.length ? plan.meta_messages : [{ role: "user", content: run.prompt }],
      category: plan.category || "NONE",
    }),
  });
  const resultBody = await resp.json().catch(() => ({}));
  if (!resp.ok || resultBody?.error) throw new HttpError(resp.ok ? 400 : resp.status, resultBody?.error || "Could not create the Meta campaign");

  await db.from("agentic_marketing_runs").update({ status: "approved", approved_by: ctx.userId, meta_connector_campaign_id: campaignId }).eq("id", run.id);
  return json({ ok: true, kind: "meta_campaign", campaign_id: campaignId, result: resultBody });
}

/* --------------------------------- plan --------------------------------- */

async function planAction(db: Row, ctx: { userId: string }, body: Row, authHeader: string) {
  const object = objectOf(body.object);
  const handlers = OBJECTS[object];
  const prompt = String(body.prompt ?? "").trim();
  if (prompt.length < 5) throw new HttpError(400, "Describe what you want to do");
  if (prompt.length > 1500) throw new HttpError(400, "That prompt is too long. Keep it under 1,500 characters.");
  const baseRaw = Array.isArray(body.base_filters) ? body.base_filters.slice(0, 20) : [];
  const base: AgentCondition[] = baseRaw.map((c: Row) => normalizeCondition(handlers.fields, c));

  const since = new Date(Date.now() - 3_600_000).toISOString();
  const { count } = await db.from("agentic_marketing_runs").select("id", { count: "exact", head: true }).eq("created_by", ctx.userId).gte("created_at", since);
  if ((count ?? 0) >= MAX_RUNS_PER_HOUR) throw new HttpError(429, "Too many plans in the last hour. Please wait a little.");

  const settings = await loadSettings(db);
  const templates = await loadTemplates(db);

  const attachmentUrl = typeof body.attachment_url === "string" && body.attachment_url.trim() ? body.attachment_url.trim() : null;
  const attachmentMedia: MetaCampaignMedia | null = body.attachment_media && typeof body.attachment_media.media_path === "string"
    ? { media_path: body.attachment_media.media_path, media_kind: body.attachment_media.media_kind === "video" ? "video" : "image", thumbnail_path: body.attachment_media.thumbnail_path || undefined }
    : null;

  const state: {
    extra: AgentCondition[]; template: TemplateInfo | null; templateName: string;
    journey: { start_iso: string; label: string } | null; question: string | null;
    templateDraft: { name: string; category: string; language: string; body: string } | null;
    metaCampaignBrief: string | null;
    followups: string[];
  } = { extra: [], template: null, templateName: "", journey: null, question: null, templateDraft: null, metaCampaignBrief: null, followups: [] };
  const toolLog: Row[] = [];

  const execute = async (name: string, args: Row): Promise<unknown> => {
    switch (name) {
      case "build_filter": {
        const conds = (Array.isArray(args.conditions) ? args.conditions : []).slice(0, 10).map((c: Row) => normalizeCondition(handlers.fields, c));
        state.extra = conds;
        const n = await handlers.count(db, [...base, ...conds]);
        return { matching: n, applied: conds.map((c) => describeCondition(handlers.fields, c)) };
      }
      case "get_template": {
        const wanted = String(args.name ?? "").trim().toLowerCase();
        const t = templates.find((x) => x.name.toLowerCase() === wanted);
        state.templateName = wanted;
        if (!t) throw new Error(`No template named ${wanted}. Synced templates: ${templates.map((x) => x.name).join(", ") || "none"}`);
        state.template = t;
        return { name: t.name, status: t.status, category: t.category, required_variables: t.requiredVariables };
      }
      case "propose_journey": {
        const start = parseIstStart(args.start_iso);
        state.templateName = String(args.template ?? state.templateName).trim().toLowerCase();
        if (!state.template || state.template.name.toLowerCase() !== state.templateName) {
          state.template = templates.find((x) => x.name.toLowerCase() === state.templateName) ?? null;
        }
        state.journey = { start_iso: `${start.date}T${start.time}`, label: String(args.label ?? "").slice(0, 60) };
        return { ok: true };
      }
      case "ask_user": {
        state.question = String(args.question ?? "").slice(0, 300) || "Could you add a little more detail?";
        return { ok: true };
      }
      case "draft_whatsapp_template": {
        const name = String(args.name ?? "").trim().toLowerCase().replace(/[^a-z0-9_]/g, "_").replace(/^[^a-z]+/, "");
        const category = String(args.category ?? "").toUpperCase();
        const language = String(args.language ?? "en").trim() || "en";
        const draftBody = String(args.body ?? "").trim();
        if (!name) throw new Error("A template name is required");
        if (!["UTILITY", "MARKETING", "AUTHENTICATION"].includes(category)) throw new Error("category must be UTILITY, MARKETING or AUTHENTICATION");
        if (!draftBody) throw new Error("A message body is required");
        state.templateDraft = { name, category, language, body: draftBody };
        return { ok: true };
      }
      case "draft_meta_campaign": {
        state.metaCampaignBrief = String(args.campaign_brief ?? prompt).trim().slice(0, 1500) || prompt;
        return { ok: true };
      }
      case "note_followup": {
        const description = String(args.description ?? "").trim().slice(0, 300);
        if (description) state.followups.push(description);
        return { ok: true };
      }
      default:
        throw new Error(`Unknown tool ${name}`);
    }
  };

  const now = new Date();
  const system = buildPlannerPrompt({
    object, fields: handlers.fields, prompt, now, settings, templates: templates.map((t) => t.name),
    currentFilters: base.map((c) => describeCondition(handlers.fields, c)), hasAttachment: !!(attachmentUrl || attachmentMedia),
  });
  const messages: Row[] = [
    { role: "system", content: system },
    { role: "user", content: "Plan the request above by calling the tools." },
  ];
  const tools = toolDefinitions(handlers.fields);

  for (let round = 0; round < MAX_ROUNDS; round++) {
    const msg = await callGateway(messages, tools);
    const calls: Row[] = Array.isArray(msg.tool_calls) ? msg.tool_calls : [];
    if (calls.length === 0) break;
    messages.push({ role: "assistant", content: msg.content ?? null, tool_calls: calls });
    for (const call of calls) {
      const name = String(call.function?.name ?? "");
      let args: Row = {};
      try { args = JSON.parse(call.function?.arguments || "{}"); } catch { args = {}; }
      let content: string;
      const entry: Row = { name, args };
      try {
        const result = await execute(name, args);
        entry.result = result;
        content = JSON.stringify(result);
      } catch (e) {
        entry.error = (e as Error).message;
        content = `Error: ${(e as Error).message}`;
      }
      toolLog.push(entry);
      messages.push({ role: "tool", tool_call_id: call.id, content });
    }
    if (state.question || state.journey || state.templateDraft || state.metaCampaignBrief) break;
  }

  let plan: Row;
  let planObject = object as string;
  if (state.question) {
    plan = { kind: "question", question: state.question };
  } else if (state.metaCampaignBrief) {
    planObject = "meta_campaign";
    plan = await planMetaCampaign(authHeader, state.metaCampaignBrief, attachmentMedia);
    plan.followups = state.followups;
  } else if (state.templateDraft) {
    planObject = "template";
    const { name, category, language, body: draftBody } = state.templateDraft;
    const { storedBody } = buildStoredBody(draftBody);
    const friendlyVars = extractFriendlyVariables(draftBody);
    const variableSamples: Record<string, string> = {};
    friendlyVars.forEach((v, idx) => { variableSamples[String(idx + 1)] = defaultSampleForVariable(v); });
    const contentType: "text" | "media" = attachmentUrl ? "media" : "text";
    const { data: existing } = await db.from("whatsapp_templates").select("id").eq("name", `bb_${name}`).maybeSingle();
    const verdict = checkTemplatePlan({ nameTaken: !!existing, category, body: draftBody, contentType, hasMedia: !!attachmentUrl });
    plan = {
      kind: "template", name, category, language, body: draftBody, stored_body: storedBody,
      content_type: contentType, media_url: attachmentUrl, variable_samples: variableSamples,
      checks: verdict.checks, blocked: verdict.blocked, followups: state.followups,
    };
  } else if (state.journey) {
    const start = parseIstStart(state.journey.start_iso);
    const matching = await handlers.count(db, [...base, ...state.extra]);
    const sample = await handlers.sample(db, [...base, ...state.extra], 4);
    const verdict = checkJourneyPlan({ template: state.template, templateName: state.templateName, start, now, matching, settings });
    const label = (state.template?.name ?? state.templateName).replace(/_/g, " ");
    plan = {
      kind: "journey", object, base_filters: base, extra_conditions: state.extra,
      template: state.template ? { id: state.template.id, name: state.template.name, category: state.template.category, status: state.template.status, body: state.template.body, twilio_content_sid: state.template.twilioContentSid, required_variables: state.template.requiredVariables } : null,
      template_name: state.templateName, start_iso: state.journey.start_iso, start_label: state.journey.label,
      matching, sample: maskedSample(sample, handlers.nameKey), cost_estimate: Math.round(matching * settings.cost_per_message * 100) / 100,
      journey_name: `${label.charAt(0).toUpperCase()}${label.slice(1)} · ${state.journey.label || state.journey.start_iso}`.slice(0, 80),
      filters_text: [...base, ...state.extra].map((c) => describeCondition(handlers.fields, c)),
      checks: verdict.checks, blocked: verdict.blocked, needs_second_confirmation: verdict.needsSecondConfirmation,
      followups: state.followups,
    };
  } else {
    plan = { kind: "question", question: `I could not turn that into a journey. Say what to send, to whom, and when, for example: "Send welcome_offer to ${OBJECT_LABELS[object]} in <category> starting tomorrow". Or describe a Meta/Facebook ad campaign to create.` };
  }

  const { data: run, error: runErr } = await db.from("agentic_marketing_runs").insert({
    object: planObject, prompt, status: "planned", plan, tool_calls: toolLog, model: MODEL, created_by: ctx.userId,
  }).select("id").single();
  if (runErr) throw new HttpError(500, `Could not save the run: ${runErr.message}`);
  return json({ run_id: run.id, plan, tool_calls: toolLog });
}

/* -------------------------------- approve -------------------------------- */

async function approveTemplateAction(db: Row, ctx: { userId: string }, run: Row, plan: Row, authHeader: string) {
  const { data: existing } = await db.from("whatsapp_templates").select("id").eq("name", `bb_${plan.name}`).maybeSingle();
  const verdict = checkTemplatePlan({
    nameTaken: !!existing, category: plan.category, body: plan.body,
    contentType: plan.content_type, hasMedia: !!plan.media_url,
  });
  if (verdict.blocked) return json({ error: "This plan no longer passes the checks", checks: verdict.checks }, 409);

  const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
  const resp = await fetch(`${supabaseUrl}/functions/v1/whatsapp-templates`, {
    method: "POST",
    headers: { Authorization: authHeader, "Content-Type": "application/json" },
    body: JSON.stringify({
      name: `bb_${plan.name}`, category: plan.category, language: plan.language, body: plan.stored_body,
      content_type: plan.content_type, media_url: plan.media_url, variable_samples: plan.variable_samples,
    }),
  });
  const resultBody = await resp.json().catch(() => ({}));
  if (!resp.ok) throw new HttpError(resp.status, resultBody?.error || "Could not create the template");

  await db.from("agentic_marketing_runs").update({ status: "approved", approved_by: ctx.userId, template_id: resultBody.id }).eq("id", run.id);
  return json({ ok: true, kind: "template", template_id: resultBody.id });
}

async function approveAction(db: Row, ctx: { userId: string }, body: Row, authHeader: string) {
  const { data: run } = await db.from("agentic_marketing_runs").select("*").eq("id", String(body.run_id ?? "")).maybeSingle();
  if (!run) throw new HttpError(404, "Run not found");
  if (run.status !== "planned") throw new HttpError(409, `This plan is already ${run.status}`);
  const plan = run.plan as Row;
  if (plan.kind === "template") return await approveTemplateAction(db, ctx, run, plan, authHeader);
  if (plan.kind === "meta_campaign") return await approveMetaCampaignAction(db, ctx, run, plan, authHeader);
  if (plan.kind !== "journey") throw new HttpError(400, "This run has nothing to create");

  const object = objectOf(plan.object);
  const handlers = OBJECTS[object];
  const settings = await loadSettings(db);
  const now = new Date();
  const base: AgentCondition[] = Array.isArray(plan.base_filters) ? plan.base_filters : [];
  const extra: AgentCondition[] = Array.isArray(plan.extra_conditions) ? plan.extra_conditions : [];

  // Re-check everything against today's data and today's template status; the stored plan is only a proposal.
  const { data: t } = await db.from("whatsapp_templates")
    .select("id, name, status, category, body, twilio_content_sid, twilio_required_variables").eq("id", plan.template?.id ?? "").maybeSingle();
  const template: TemplateInfo | null = t ? {
    id: t.id, name: t.name, status: t.status, category: t.category, body: t.body ?? "",
    twilioContentSid: t.twilio_content_sid ?? null, requiredVariables: Array.isArray(t.twilio_required_variables) ? t.twilio_required_variables : [],
  } : null;
  const start = parseIstStart(plan.start_iso);
  const matching = await handlers.count(db, [...base, ...extra]);
  const verdict = checkJourneyPlan({ template, templateName: String(plan.template_name ?? ""), start, now, matching, settings });
  if (verdict.blocked || !template) return json({ error: "This plan no longer passes the checks", checks: verdict.checks }, 409);
  if (verdict.needsSecondConfirmation && body.confirm_over_cap !== true) {
    return json({ error: "The audience is above your cap. Confirm to continue.", needs_confirmation: true, checks: verdict.checks }, 409);
  }

  const name = String(plan.journey_name ?? "Agent journey").slice(0, 80);
  const canvas = buildJourneyCanvas(template);
  const scheduleAt = start.utc.toISOString();
  const { journey_id } = await handlers.toDraft(db, ctx, [...base, ...extra], name, canvas, scheduleAt);

  await db.from("agentic_marketing_runs").update({ status: "approved", approved_by: ctx.userId, journey_id }).eq("id", run.id);
  return json({ ok: true, kind: "journey", journey_id });
}

/* --------------------------------- other --------------------------------- */

async function rejectAction(db: Row, body: Row) {
  const { error } = await db.from("agentic_marketing_runs").update({ status: "rejected" }).eq("id", String(body.run_id ?? "")).eq("status", "planned");
  if (error) throw new HttpError(500, error.message);
  return json({ ok: true });
}

async function saveSettingsAction(db: Row, ctx: { userId: string }, body: Row) {
  const n = (v: unknown, min: number, max: number, label: string) => {
    const x = Number(v);
    if (!Number.isFinite(x) || x < min || x > max) throw new HttpError(400, `${label} must be between ${min} and ${max}`);
    return x;
  };
  const row = {
    id: true,
    audience_cap: Math.round(n(body.audience_cap, 1, 100000, "Audience cap")),
    send_window_start: Math.round(n(body.send_window_start, 0, 23, "Send window start")),
    send_window_end: Math.round(n(body.send_window_end, 1, 24, "Send window end")),
    ad_spend_cap: n(body.ad_spend_cap, 0, 10000000, "Daily ad spend cap"),
    cost_per_message: n(body.cost_per_message, 0, 1000, "Cost per message"),
    updated_by: ctx.userId, updated_at: new Date().toISOString(),
  };
  if (row.send_window_end <= row.send_window_start) throw new HttpError(400, "The send window must end after it starts");
  const { error } = await db.from("agentic_marketing_settings").upsert(row, { onConflict: "id" });
  if (error) throw new HttpError(500, error.message);
  return json({ ok: true });
}

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
    const supabaseServiceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
    const db = createClient(supabaseUrl, supabaseServiceKey);

    const authHeader = req.headers.get('Authorization');
    if (!authHeader) return json({ error: 'Missing authorization' }, 401);
    const { data: { user }, error: authError } = await db.auth.getUser(authHeader.replace('Bearer ', ''));
    if (authError || !user) return json({ error: 'Unauthorized' }, 401);

    // Explicit backend admin check (stricter than every other Communication Center
    // tab, which only gates at the frontend) — per explicit decision, since this
    // feature can send bulk WhatsApp messages and create Meta ad campaigns.
    const { data: isAdmin } = await db.rpc('is_system_admin', { _user_id: user.id });
    if (!isAdmin) return json({ error: 'Only an administrator can use Agentic Marketing' }, 403);

    const body: Row = await req.json().catch(() => ({}));
    const ctx = { userId: user.id };
    switch (body.action) {
      case "plan": return await planAction(db, ctx, body, authHeader);
      case "approve": return await approveAction(db, ctx, body, authHeader);
      case "reject": return await rejectAction(db, body);
      case "save-settings": return await saveSettingsAction(db, ctx, body);
      default: return json({ error: "Unknown action" }, 400);
    }
  } catch (e) {
    if (e instanceof HttpError) return json({ error: e.message }, e.status);
    console.error("agentic-marketing failed", e instanceof Error ? e.message : e);
    return json({ error: e instanceof Error ? e.message : "Something went wrong" }, 500);
  }
});
