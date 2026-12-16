import { supabase } from "@/integrations/supabase/client";
import type { RunInput, RunResult, SignalRow, SignalRunRow, SignalState } from "./types";

// The two tables are new, so the generated database types don't know them yet.
// deno-lint-ignore no-explicit-any
const db = supabase as any;

export async function runSignals(input: RunInput): Promise<RunResult> {
  const { data, error } = await supabase.functions.invoke("signals", { body: { action: "run", ...input } });
  if (error) {
    let msg = (data as { error?: string } | null)?.error ?? error.message ?? "Search failed";
    try {
      const ctx = (error as { context?: Response }).context;
      if (ctx && typeof ctx.json === "function") { const j = await ctx.json(); if (j?.error) msg = j.error; }
    } catch { /* keep the generic message */ }
    throw new Error(msg);
  }
  if (data?.error) throw new Error(data.error);
  return data as RunResult;
}

export async function listRuns(): Promise<SignalRunRow[]> {
  const { data, error } = await db.from("signal_runs").select("*").order("created_at", { ascending: false }).limit(30);
  if (error) throw new Error(error.message);
  return (data ?? []) as SignalRunRow[];
}

export async function getRunSignals(runId: string): Promise<SignalRow[]> {
  const { data, error } = await db.from("signals").select("*").eq("run_id", runId).order("rank", { ascending: true });
  if (error) throw new Error(error.message);
  return (data ?? []) as SignalRow[];
}

export async function listSaved(): Promise<SignalRow[]> {
  const { data, error } = await db.from("signals").select("*").eq("state", "saved").order("created_at", { ascending: false }).limit(200);
  if (error) throw new Error(error.message);
  return (data ?? []) as SignalRow[];
}

export async function setSignalState(id: string, state: SignalState): Promise<void> {
  const { error } = await db.from("signals").update({ state }).eq("id", id);
  if (error) throw new Error(error.message);
}
