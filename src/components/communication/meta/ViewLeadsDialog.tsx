// "Fetch leads" dialog for a lead-form (instant form) ad. Opening it pulls the latest
// submissions from Meta into meta_lead_submissions and lists them here. Display + CSV export
// only — nothing is written into this app's CRM (by explicit product decision).
import { useEffect, useMemo, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { AlertTriangle, Download, Loader2, RefreshCw, Users } from "lucide-react";
import { toast } from "sonner";
import { invokeMetaApi } from "@/lib/metaInvoke";

export type ViewLeadsAd = { id: string; name: string; meta_ad_id: string | null; lead_form_id: string | null };

interface Props {
  ad: ViewLeadsAd | null;
  onOpenChange: (open: boolean) => void;
}

type FieldData = Array<{ name: string; values?: string[] }>;
type SubmissionRow = {
  id: string;
  external_id: string;
  form_external_id: string | null;
  created_time: string | null;
  is_organic: boolean | null;
  field_data: FieldData | null;
};

// Meta's standard instant-form keys get pinned columns; every other key becomes its own column.
const STANDARD_KEYS = new Set(["full_name", "first_name", "last_name", "email", "phone_number", "phone"]);

function fieldMap(fieldData: FieldData | null | undefined) {
  const map: Record<string, string> = {};
  for (const f of fieldData || []) map[String(f.name).toLowerCase()] = (f.values || []).join(", ");
  return map;
}
const nameOf = (fm: Record<string, string>) => fm.full_name || [fm.first_name, fm.last_name].filter(Boolean).join(" ");
const phoneOf = (fm: Record<string, string>) => fm.phone_number || fm.phone || "";
const titleCase = (s: string) => s.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
const formatIst = (iso: string | null) => {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return `${d.toLocaleString("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short" })} IST`;
};
const csvCell = (v: string) => (v.includes(",") || v.includes('"') || v.includes("\n") ? `"${v.replace(/"/g, '""')}"` : v);
function triggerDownload(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export function ViewLeadsDialog({ ad, onOpenChange }: Props) {
  const [loading, setLoading] = useState(false);
  const [fetching, setFetching] = useState(false);
  const [rows, setRows] = useState<SubmissionRow[]>([]);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [lastFetch, setLastFetch] = useState<{ fetched: number; created: number } | null>(null);

  const load = async (current: ViewLeadsAd) => {
    setLoading(true);
    const filters = [`ad_id.eq.${current.id}`];
    if (current.meta_ad_id) filters.push(`ad_external_id.eq.${current.meta_ad_id}`);
    const { data } = await supabase
      .from("meta_lead_submissions")
      .select("id, external_id, form_external_id, created_time, is_organic, field_data")
      .or(filters.join(","))
      .order("created_time", { ascending: false });
    setRows((data || []) as unknown as SubmissionRow[]);
    setLoading(false);
  };

  // Read the latest submissions from Meta into meta_lead_submissions.
  const fetchFromMeta = async (current: ViewLeadsAd) => {
    setFetching(true);
    setFetchError(null);
    try {
      const data = await invokeMetaApi<{ fetched: number; created: number }>("sync_leads", { ad_id: current.id });
      setLastFetch({ fetched: data.fetched, created: data.created });
    } catch (e) {
      setFetchError(e instanceof Error ? e.message : "Could not reach Meta");
    } finally {
      setFetching(false);
      await load(current);
    }
  };

  useEffect(() => {
    if (ad) {
      setRows([]); setFetchError(null); setLastFetch(null);
      fetchFromMeta(ad);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ad?.id]);

  const customKeys = useMemo(() => {
    const seen = new Set<string>();
    const order: string[] = [];
    for (const r of rows) for (const f of r.field_data || []) {
      const k = String(f.name).toLowerCase();
      if (!STANDARD_KEYS.has(k) && !seen.has(k)) { seen.add(k); order.push(k); }
    }
    return order;
  }, [rows]);

  const exportCsv = () => {
    if (!ad) return;
    const headers = ["Submission ID", "Date (IST)", "Name", "Phone", "Email", "Ad Name", "Ad ID", "Form ID", "Type", ...customKeys.map(titleCase)];
    const lines = [headers.map(csvCell).join(",")];
    for (const r of rows) {
      const fm = fieldMap(r.field_data);
      const cells = [
        r.external_id, r.created_time || "", nameOf(fm), phoneOf(fm), fm.email || "",
        ad.name || "", ad.meta_ad_id || "", r.form_external_id || ad.lead_form_id || "",
        r.is_organic ? "Organic" : "Paid ad",
        ...customKeys.map((k) => fm[k] || ""),
      ];
      lines.push(cells.map((c) => csvCell(String(c))).join(","));
    }
    const safeName = (ad.name || "ad").replace(/[^a-z0-9]+/gi, "_");
    triggerDownload(new Blob([lines.join("\n")], { type: "text/csv;charset=utf-8" }), `Meta_Leads_${safeName}_${new Date().toISOString().slice(0, 10)}.csv`);
    toast.success(`Exported ${rows.length} lead${rows.length === 1 ? "" : "s"} to CSV`);
  };

  return (
    <Dialog open={!!ad} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-[95vw] w-[95vw] h-[92vh] flex flex-col gap-0 p-0 overflow-hidden">
        <DialogHeader className="border-b px-6 py-4">
          <DialogTitle>Leads from Meta · {ad?.name}</DialogTitle>
          <DialogDescription>Responses people submitted on this ad's instant form, read directly from Meta.</DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-3 border-b px-6 py-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <Badge variant="secondary" className="gap-1"><Users className="h-3 w-3" />{rows.length} lead{rows.length === 1 ? "" : "s"}</Badge>
            {fetching ? (
              <span className="inline-flex items-center gap-1 text-muted-foreground"><Loader2 className="h-3.5 w-3.5 animate-spin" /> Fetching from Meta…</span>
            ) : lastFetch ? (
              <span className="text-muted-foreground">Meta returned {lastFetch.fetched}, {lastFetch.created} new.</span>
            ) : null}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="outline" size="sm" onClick={() => ad && fetchFromMeta(ad)} disabled={fetching} className="gap-2">
              <RefreshCw className={`h-4 w-4 ${fetching ? "animate-spin" : ""}`} /> Fetch from Meta
            </Button>
            <Button variant="outline" size="sm" onClick={exportCsv} disabled={rows.length === 0} className="gap-2">
              <Download className="h-4 w-4" /> Export to CSV
            </Button>
          </div>
        </div>

        {fetchError && (
          <div className="mx-6 mt-3 flex items-start gap-2 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-destructive" />
            <span>Meta could not be read: {fetchError} Showing what was fetched earlier.</span>
          </div>
        )}

        <div className="flex-1 overflow-auto px-6 py-4">
          {loading && rows.length === 0 ? (
            <div className="space-y-2">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-10 w-full" />)}</div>
          ) : rows.length === 0 ? (
            <div className="flex flex-col items-center gap-2 py-16 text-center text-muted-foreground">
              <p>No submissions for this ad yet.</p>
              <p className="text-xs">Leads appear here once people fill in the instant form on Meta.</p>
            </div>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="whitespace-nowrap">Date (IST)</TableHead>
                  <TableHead>Name</TableHead>
                  <TableHead>Phone</TableHead>
                  <TableHead>Email</TableHead>
                  {customKeys.map((k) => <TableHead key={k} className="whitespace-nowrap">{titleCase(k)}</TableHead>)}
                  <TableHead>Type</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((r) => {
                  const fm = fieldMap(r.field_data);
                  return (
                    <TableRow key={r.id}>
                      <TableCell className="whitespace-nowrap text-xs">{formatIst(r.created_time)}</TableCell>
                      <TableCell className="font-medium">{nameOf(fm) || "—"}</TableCell>
                      <TableCell className="whitespace-nowrap">{phoneOf(fm) || "—"}</TableCell>
                      <TableCell>{fm.email || "—"}</TableCell>
                      {customKeys.map((k) => <TableCell key={k}>{fm[k] || "—"}</TableCell>)}
                      <TableCell><Badge variant={r.is_organic ? "outline" : "secondary"}>{r.is_organic ? "Organic" : "Paid ad"}</Badge></TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
