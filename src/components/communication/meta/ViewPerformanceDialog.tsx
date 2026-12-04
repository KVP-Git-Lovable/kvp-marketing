// "View Performance" dialog for a single Meta ad — live ad-level insights (spend, CPM, CPC,
// CTR, leads, etc.) read directly from Meta's /insights edge for that ad. Display only, no
// local cache, mirroring ViewLeadsDialog.tsx's fetch-on-open pattern.
import { useEffect, useState } from "react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { AlertTriangle, RefreshCw } from "lucide-react";
import { invokeMetaApi } from "@/lib/metaInvoke";

export type ViewPerformanceAd = { id: string; name: string; meta_ad_id: string | null };

interface Props {
  ad: ViewPerformanceAd | null;
  onOpenChange: (open: boolean) => void;
}

type MetaAction = { action_type: string; value: string };
type InsightsRow = {
  impressions?: string;
  reach?: string;
  clicks?: string;
  unique_clicks?: string;
  ctr?: string;
  cpc?: string;
  cpm?: string;
  spend?: string;
  frequency?: string;
  actions?: MetaAction[];
  date_start?: string;
  date_stop?: string;
  account_currency?: string;
};

const DATE_PRESETS = [
  { value: "maximum", label: "Lifetime" },
  { value: "last_7d", label: "Last 7 days" },
  { value: "last_14d", label: "Last 14 days" },
  { value: "last_30d", label: "Last 30 days" },
  { value: "this_month", label: "This month" },
];

const actionCount = (actions: MetaAction[] | undefined, type: string) =>
  actions?.find((a) => a.action_type === type)?.value;

// Meta reports money in the ad account's own currency.
const fmtMoney = (v: string | number | undefined, currency = "INR") =>
  v === undefined ? "—" : new Intl.NumberFormat("en-IN", { style: "currency", currency, minimumFractionDigits: 2 }).format(Number(v));
const fmtNumber = (v: string | undefined) => (v === undefined ? "—" : Number(v).toLocaleString("en-IN"));
const fmtPercent = (v: string | undefined) => (v === undefined ? "—" : `${Number(v).toFixed(2)}%`);

function StatTile({ label, value, emphasize }: { label: string; value: string; emphasize?: boolean }) {
  return (
    <div className={`rounded-lg border p-4 ${emphasize ? "border-primary/40 bg-primary/5" : ""}`}>
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className={`mt-1 font-semibold ${emphasize ? "text-2xl" : "text-lg"}`}>{value}</p>
    </div>
  );
}

export function ViewPerformanceDialog({ ad, onOpenChange }: Props) {
  const [loading, setLoading] = useState(false);
  const [datePreset, setDatePreset] = useState("maximum");
  const [totals, setTotals] = useState<InsightsRow | null>(null);
  const [adName, setAdName] = useState<string>("");
  const [fetchError, setFetchError] = useState<string | null>(null);

  const load = async (current: ViewPerformanceAd, preset: string) => {
    setLoading(true);
    setFetchError(null);
    try {
      const data = await invokeMetaApi<{ ad: { id: string; name: string }; totals: InsightsRow | null }>("ad_insights", {
        ad_id: current.id,
        date_preset: preset,
      });
      setTotals(data.totals);
      setAdName(data.ad?.name || current.name);
    } catch (e) {
      setFetchError(e instanceof Error ? e.message : "Could not reach Meta");
      setTotals(null);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (ad) {
      setTotals(null);
      setAdName(ad.name);
      load(ad, datePreset);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ad?.id]);

  const leadCount = actionCount(totals?.actions, "lead");
  const linkClicks = actionCount(totals?.actions, "link_click");
  const spend = totals?.spend ? Number(totals.spend) : undefined;
  const leads = leadCount ? Number(leadCount) : undefined;
  const costPerLead = spend !== undefined && leads !== undefined && leads > 0 ? spend / leads : undefined;

  return (
    <Dialog open={!!ad} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>Performance · {adName}</DialogTitle>
          <DialogDescription>Ad-level stats read live from Meta's Ads Manager data for this ad.</DialogDescription>
        </DialogHeader>

        <div className="flex items-center justify-between gap-2">
          <Select value={datePreset} onValueChange={(v) => { setDatePreset(v); if (ad) load(ad, v); }}>
            <SelectTrigger className="w-44"><SelectValue /></SelectTrigger>
            <SelectContent>
              {DATE_PRESETS.map((p) => <SelectItem key={p.value} value={p.value}>{p.label}</SelectItem>)}
            </SelectContent>
          </Select>
          <Button variant="outline" size="sm" onClick={() => ad && load(ad, datePreset)} disabled={loading} className="gap-2">
            <RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} /> Refresh
          </Button>
        </div>

        {fetchError && (
          <div className="flex items-start gap-2 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-destructive" />
            <span>{fetchError}</span>
          </div>
        )}

        {loading ? (
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            {Array.from({ length: 9 }).map((_, i) => <Skeleton key={i} className="h-20 w-full" />)}
          </div>
        ) : !totals ? (
          !fetchError && (
            <p className="py-10 text-center text-muted-foreground">No data for this period.</p>
          )
        ) : (
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            <StatTile label="Total Spent" value={fmtMoney(totals.spend, totals.account_currency)} emphasize />
            <StatTile label="Meta Leads" value={fmtNumber(leadCount)} />
            <StatTile label="Cost per Lead" value={fmtMoney(costPerLead, totals.account_currency)} />
            <StatTile label="CPM" value={fmtMoney(totals.cpm, totals.account_currency)} />
            <StatTile label="CPC" value={fmtMoney(totals.cpc, totals.account_currency)} />
            <StatTile label="CTR" value={fmtPercent(totals.ctr)} />
            <StatTile label="Impressions" value={fmtNumber(totals.impressions)} />
            <StatTile label="Reach" value={fmtNumber(totals.reach)} />
            <StatTile label="Frequency" value={totals.frequency ? Number(totals.frequency).toFixed(2) : "—"} />
            <StatTile label="Link Clicks" value={fmtNumber(linkClicks)} />
            <StatTile label="Total Clicks" value={fmtNumber(totals.clicks)} />
            <StatTile label="Unique Clicks" value={fmtNumber(totals.unique_clicks)} />
          </div>
        )}
        {totals && (
          <p className="text-xs text-muted-foreground">
            {totals.date_start} to {totals.date_stop}
          </p>
        )}
      </DialogContent>
    </Dialog>
  );
}
