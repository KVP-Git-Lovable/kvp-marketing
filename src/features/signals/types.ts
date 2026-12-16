export type Reliability = "high" | "medium" | "low";
export type SignalState = "new" | "saved" | "dismissed";

export interface SignalSource { link: string; domain: string; published: string | null }

export interface SignalRow {
  id: string; run_id: string; rank: number; headline: string;
  company: string | null; person: string | null; designation: string | null; region: string | null;
  pain_point: string; evidence: string; why_it_matters: string | null;
  score: number; reliability: Reliability; reliability_reason: string | null;
  sources: SignalSource[]; state: SignalState; created_at: string;
}

export interface SignalRunRow {
  id: string; prompt: string; status: "running" | "done" | "failed";
  filters: { days?: number | null; region?: string | null; extra_feeds?: string[] } | null;
  stats: { shown?: number; articles_scanned?: number; articles_read?: number; dropped_unverified?: number; feeds_failed?: number; notes?: string[] } | null;
  error: string | null; created_at: string;
}

export interface RunInput { prompt: string; days?: number; region?: string; extra_feeds?: string[] }
export interface RunResult { run_id: string; notes: string[]; stats: Record<string, unknown> }
