import { useCallback, useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import {
  ReactFlow, Background, Controls, MiniMap, Panel, addEdge,
  useNodesState, useEdgesState, type Node, type Edge, type Connection,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { journeyActionsFetch } from "@/lib/journeyActionsFetch";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  ArrowLeft, Users, MessageCircleMore, Clock, GitBranch, MessageCircle, Tag, LogOut,
  Save, Play, Pause, BarChart3, Pencil, Megaphone, Undo2, Copy, UserCheck,
} from "lucide-react";
import { toast } from "sonner";
import { journeyNodeTypes } from "@/components/journey/JourneyNodes";
import { NodePropertyPanel, type MetaAdLinkInfo } from "@/components/journey/NodePropertyPanel";
import { JourneySettingsPanel } from "@/components/journey/JourneySettingsPanel";
import { JourneyAnalyticsTab } from "@/components/journey/JourneyAnalyticsTab";
import { JourneyHighlights } from "@/components/journey/JourneyHighlights";
import { JourneyMembers } from "@/components/journey/JourneyMembers";
import { EditJourneyDetailsDialog } from "@/components/journey/EditJourneyDetailsDialog";
import { JourneyAudiencePreviewDialog } from "@/components/journey/JourneyAudiencePreviewDialog";
import { useMessageResponseLiveCounts } from "@/hooks/useMessageResponseLiveCounts";
import { useEngineFeatures } from "@/hooks/useEngineFeatures";
import { entryBranches } from "@/lib/journeyEngine";
import { useAdResponseLiveCounts } from "@/hooks/useAdResponseLiveCounts";
import { useMetaApiFeatures } from "@/hooks/useMetaApiFeatures";
import { ViewLeadsDialog, type ViewLeadsAd } from "@/components/communication/meta/ViewLeadsDialog";
import { ViewPerformanceDialog } from "@/components/communication/meta/ViewPerformanceDialog";

import { MARKETING_SEGMENT_TYPES } from "@/lib/marketingSegments";

interface WhatsAppTemplate { id: string; name: string; body?: string }
interface MetaAdSetOption { id: string; name: string; campaign_name?: string; custom_audience_name?: string; custom_audience_row_count?: number; start_at?: string | null; end_at?: string | null }
interface JourneyDetail {
  id: string; name: string; status: string;
  segment_type: string;
  filters: { category?: string; territory_id?: string; beat_id?: string; list_view_id?: string };
  canvas_data: { nodes?: Node[]; edges?: Edge[]; steps?: unknown[] };
  approval_status: string;
  approval_notes: string | null;
  objective?: string | null;
  start_date?: string | null;
  end_date?: string | null;
  budget_cap?: number | null;
  description?: string | null;
  schedule: { id: string; schedule_type: string; start_at: string; recurrence_rule: string | null; next_run_at: string | null } | null;
  excluded_contacts: Array<{ id: string; retailer_id: string; reason: string | null; excluded_at: string; retailers: { name: string; phone: string } | null }>;
  cost_settings: { whatsapp_cost_per_message: number } | null;
  sent_message_count: number;
  enrolled_count: number;
  completed_count: number;
  owner_id?: string | null;
  created_by?: string | null;
}

const statusColors: Record<string, string> = {
  draft: "bg-muted text-muted-foreground",
  active: "bg-green-100 text-green-800 dark:bg-green-900 dark:text-green-200",
  paused: "bg-yellow-100 text-yellow-800 dark:bg-yellow-900 dark:text-yellow-200",
  completed: "bg-blue-100 text-blue-800 dark:bg-blue-900 dark:text-blue-200",
  archived: "bg-muted text-muted-foreground",
};

// Exit is available from the toolbar but not auto-added here — an Entry
// node with no outgoing edge is already handled as a safe dead end by
// both journey-actions (publish) and process-journeys (sweep), so a new
// journey starts as just Entry and the author adds Exit only if/when needed.
export const defaultScaffold = (): { nodes: Node[]; edges: Edge[] } => ({
  nodes: [
    { id: "entry-1", type: "entry", position: { x: 250, y: 0 }, data: { category: "any" } },
  ],
  edges: [],
});

let idCounter = 1;
const nextId = (prefix: string) => `${prefix}-${Date.now()}-${idCounter++}`;

export default function JourneyCanvas({ journeyId, onBack, initialTab }: { journeyId: string; onBack: () => void; initialTab?: string }) {
  const queryClient = useQueryClient();
  const [nodes, setNodes, onNodesChange] = useNodesState<Node>([]);
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [activeTab, setActiveTab] = useState(initialTab || "canvas");
  const [editDetailsOpen, setEditDetailsOpen] = useState(false);
  const [audiencePreviewOpen, setAudiencePreviewOpen] = useState(false);

  const invoke = async (payload: Record<string, unknown>) => {
    const response = await journeyActionsFetch({ method: "POST", body: payload });
    const json = await response.json();
    if (!response.ok) throw new Error(json.error || "Request failed");
    return json;
  };

  const { data: journey } = useQuery({
    queryKey: ["journey-detail", journeyId],
    queryFn: async () => {
      const res = await journeyActionsFetch({ query: `id=${encodeURIComponent(journeyId)}` });
      if (!res.ok) throw new Error("Failed to load journey");
      return res.json() as Promise<JourneyDetail>;
    },
  });

  const { data: templates = [] } = useQuery({
    queryKey: ["whatsapp-templates-for-journeys"],
    queryFn: async () => {
      const { data, error } = await supabase.from("whatsapp_templates").select("id, name, body").eq("status", "approved").ilike("name", "kvp_%").order("name");
      if (error) throw error;
      return data as WhatsAppTemplate[];
    },
  });

  const { data: adSets = [] } = useQuery({
    queryKey: ["meta-ad-sets-for-journeys"],
    queryFn: async () => {
      const { data, error } = await supabase.functions.invoke("meta-api", { body: { action: "ad_sets_list" } });
      if (error) throw error;
      // Only ad sets with a Custom Audience already attached — the raw synced list includes
      // every ad set on the connected account, which can be large and carry naming that has
      // nothing to do with audience targeting; requiring one already attached (set up from
      // Meta → Advertisements → Ad Sets) keeps this picker to ones meant for this.
      return (data || [])
        .filter((a: any) => !!a.custom_audience_row_id)
        .map((a: any) => ({
          id: a.id, name: a.name, campaign_name: a.meta_campaigns?.name,
          custom_audience_name: a.meta_custom_audiences?.name, custom_audience_row_count: a.meta_custom_audiences?.row_count,
          start_at: a.start_at, end_at: a.end_at,
        })) as MetaAdSetOption[];
    },
  });

  const isMarketingJourney = !!journey && MARKETING_SEGMENT_TYPES.has(journey.segment_type);
  const listViewId = journey?.filters?.list_view_id;

  const { data: listViewMeta } = useQuery({
    queryKey: ["journey-canvas-list-view-meta", listViewId],
    queryFn: async () => {
      const { data, error } = await supabase.from("marketing_contact_list_views").select("name").eq("id", listViewId).single();
      if (error) throw error;
      return data as { name: string };
    },
    enabled: isMarketingJourney && !!listViewId,
  });

  const { data: audienceCount } = useQuery({
    queryKey: ["journey-canvas-audience-count", listViewId],
    queryFn: async () => {
      const { data: { session } } = await supabase.auth.getSession();
      const response = await fetch(`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/marketing-list-view-resolve`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${session?.access_token}` },
        body: JSON.stringify({ list_view_id: listViewId, mode: "count" }),
      });
      const json = await response.json();
      if (!response.ok) throw new Error(json.error || "Failed to load audience count");
      return json.count as number;
    },
    enabled: isMarketingJourney && !!listViewId,
  });

  useEffect(() => {
    if (!journey || loaded) return;
    const cd = journey.canvas_data || {};
    if (cd.nodes && cd.nodes.length > 0) {
      setNodes(cd.nodes);
      setEdges(cd.edges || []);
    } else {
      const scaffold = defaultScaffold();
      setNodes(scaffold.nodes);
      setEdges(scaffold.edges);
    }
    setLoaded(true);
  }, [journey, loaded, setNodes, setEdges]);

  const { data: messageCounts } = useMessageResponseLiveCounts(journeyId, nodes, edges);
  const { data: adCounts } = useAdResponseLiveCounts(journeyId, nodes);
  const liveCounts = { ...messageCounts, ...adCounts };

  const metaFeatures = useMetaApiFeatures();
  const { data: adsByAdSet } = useQuery({
    queryKey: ["meta-ads-for-journeys"],
    queryFn: async () => {
      const { data, error } = await supabase.from("meta_ads").select("id, name, meta_ad_id, ad_set_id, creative").not("meta_ad_id", "is", null);
      if (error) throw error;
      const grouped: Record<string, ViewLeadsAd[]> = {};
      for (const a of data || []) {
        const leadFormId = (a.creative as { lead_form_id?: string } | null)?.lead_form_id || null;
        (grouped[a.ad_set_id] ||= []).push({ id: a.id, name: a.name, meta_ad_id: a.meta_ad_id, lead_form_id: leadFormId });
      }
      return grouped;
    },
  });
  const [leadsAd, setLeadsAd] = useState<ViewLeadsAd | null>(null);
  const [performanceAd, setPerformanceAd] = useState<ViewLeadsAd | null>(null);

  const { data: metaAdPushedCounts } = useQuery({
    queryKey: ["journey-meta-ad-links", journeyId],
    queryFn: async () => {
      const { data, error } = await supabase.from("journey_meta_ad_links").select("node_id, pushed_count, meta_custom_audience_row_id").eq("journey_id", journeyId);
      if (error) throw error;
      return {
        counts: Object.fromEntries((data || []).map((r) => [r.node_id, r.pushed_count])) as Record<string, number>,
        // Steps that own an audience. A step linked while "Don't push contacts" was on has none yet.
        withAudience: (data || []).filter((r) => !!r.meta_custom_audience_row_id).map((r) => r.node_id as string),
      };
    },
    enabled: !!journeyId,
  });
  const metaAdLinkedNodeIds = new Set(metaAdPushedCounts?.withAudience || []);
  const metaAdAnyLink = Object.keys(metaAdPushedCounts?.counts || {}).length > 0;
  const engineFeatures = useEngineFeatures();
  const branches = entryBranches(nodes as Array<{ id: string; type?: string }>, edges);

  // Schedule/pause status per Meta Ad node, and which ad sets other journeys already use.
  const { data: metaAdLinks } = useQuery({
    queryKey: ["journey-meta-ad-link-info", journeyId],
    queryFn: async () => {
      const { data, error } = await supabase.from("journey_meta_ad_links")
        .select("node_id, applied_at, applied_start_at, applied_end_at, last_error, paused_by_journey, applied_budget, applied_budget_type, spend_amount").eq("journey_id", journeyId);
      if (error) throw error;
      return Object.fromEntries((data || []).map((r) => [r.node_id, r])) as Record<string, MetaAdLinkInfo>;
    },
    enabled: !!journeyId,
  });
  const { data: adSetSharing } = useQuery({
    queryKey: ["journey-meta-ad-sharing", journeyId],
    queryFn: async () => {
      const { data, error } = await supabase.from("journey_meta_ad_links")
        .select("meta_ad_set_row_id, journeys(name)").neq("journey_id", journeyId);
      if (error) throw error;
      const out: Record<string, string[]> = {};
      for (const r of (data || []) as unknown as Array<{ meta_ad_set_row_id: string; journeys: { name: string } | null }>) {
        if (r.journeys?.name) (out[r.meta_ad_set_row_id] ||= []).push(r.journeys.name);
      }
      return out;
    },
    enabled: !!journeyId,
  });

  // Meta spend (cached 5 min server-side) for the budget bar and node cards.
  const { data: metaSpend } = useQuery({
    queryKey: ["journey-meta-spend", journeyId],
    enabled: !!journeyId && metaAdAnyLink,
    staleTime: 5 * 60_000,
    queryFn: async () => {
      const r = await invoke({ action: "refresh-meta-spend", journey_id: journeyId });
      queryClient.invalidateQueries({ queryKey: ["journey-meta-ad-link-info", journeyId] });
      return r as { spend_total: number };
    },
  });

  const [, setSearchParams] = useSearchParams();
  const cloneMutation = useMutation({
    mutationFn: () => invoke({ action: "clone", journey_id: journeyId }),
    onSuccess: (copy) => {
      queryClient.invalidateQueries({ queryKey: ["journeys"] });
      toast.success("Copy created as a draft");
      onBack();
      setSearchParams((prev) => { const next = new URLSearchParams(prev); next.set("journey", copy.id); return next; }, { replace: true });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const onConnect = useCallback((connection: Connection) => setEdges((eds) => addEdge(connection, eds)), [setEdges]);

  const addNode = (type: "message" | "delay" | "decision" | "message_response" | "meta_ad" | "ad_response" | "exit") => {
    const defaults: Record<string, Record<string, unknown>> = {
      message: { template_id: "" },
      delay: { duration: 1, unit: "hours" },
      decision: { condition: "sent_ok" },
      message_response: { condition: "read", wait_value: 1, wait_unit: "hours" },
      meta_ad: { ad_set_row_id: "", audience_replace_confirmed: false, schedule_mode: "follow_journey" },
      ad_response: { condition: "submitted_lead", wait_value: 24, wait_unit: "hours" },
      exit: {},
    };
    const maxY = nodes.reduce((m, n) => Math.max(m, n.position.y), 0);
    const newNode: Node = { id: nextId(type), type, position: { x: 250 + (nodes.length % 3) * 40, y: maxY + 140 }, data: defaults[type] };
    setNodes((ns) => [...ns, newNode]);
  };

  const updateNodeData = (id: string, data: Record<string, unknown>) =>
    setNodes((ns) => ns.map((n) => (n.id === id ? { ...n, data } : n)));

  const deleteNode = (id: string) => {
    setNodes((ns) => ns.filter((n) => n.id !== id));
    setEdges((es) => es.filter((e) => e.source !== id && e.target !== id));
    setSelectedId(null);
  };

  const saveMutation = useMutation({
    mutationFn: () => invoke({ action: "update", journey_id: journeyId, nodes, edges }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["journeys"] });
      queryClient.invalidateQueries({ queryKey: ["journey-detail", journeyId] });
      toast.success("Journey saved");
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const publishMutation = useMutation({
    mutationFn: () => invoke({ action: "publish", journey_id: journeyId }),
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: ["journeys"] });
      queryClient.invalidateQueries({ queryKey: ["journey-detail", journeyId] });
      toast.success(data.scheduled && data.start_date
        ? `Campaign scheduled to start ${new Date(data.start_date).toLocaleString()}`
        : `Journey published — ${data.newly_enrolled} retailer(s) enrolled`);
      if (data.branch_warning) toast.warning(data.branch_warning);
      for (const warning of data.meta_warnings || []) toast.warning(warning);
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const revertToDraftMutation = useMutation({
    mutationFn: () => invoke({ action: "revert-to-draft", journey_id: journeyId }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["journeys"] });
      queryClient.invalidateQueries({ queryKey: ["journey-detail", journeyId] });
      toast.success("Campaign moved back to draft");
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const pauseMutation = useMutation({
    mutationFn: () => invoke({ action: "pause", journey_id: journeyId }),
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: ["journeys"] });
      queryClient.invalidateQueries({ queryKey: ["journey-detail", journeyId] });
      queryClient.invalidateQueries({ queryKey: ["journey-meta-ad-link-info", journeyId] });
      toast.success(data?.meta_paused > 0 ? `Journey paused — ${data.meta_paused} Meta ad set(s) paused too` : "Journey paused");
      if (data?.meta_pause_errors?.length) toast.error(`Could not pause a Meta ad set: ${data.meta_pause_errors[0]}`);
    },
    onError: (e: Error) => toast.error(e.message),
  });

  // Saves the canvas first so the node's dates are what Meta receives, then applies them.
  const applyMetaScheduleMutation = useMutation({
    mutationFn: async (nodeId: string) => {
      await invoke({ action: "update", journey_id: journeyId, nodes, edges });
      return invoke({ action: "apply-meta-ad-schedule", journey_id: journeyId, node_id: nodeId });
    },
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: ["journey-detail", journeyId] });
      queryClient.invalidateQueries({ queryKey: ["journey-meta-ad-link-info", journeyId] });
      queryClient.invalidateQueries({ queryKey: ["meta-ad-sets-for-journeys"] });
      const r = data?.results?.[0];
      if (r?.status === "failed") toast.error(r.message || "Meta did not accept the schedule");
      else if (r?.status === "applied") toast.success(r.message || "Schedule applied on Meta");
      else toast.info(r?.message || "Nothing to apply");
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const renderedNodes = nodes.map((n) => {
    if ((n.type === "message_response" || n.type === "ad_response") && liveCounts[n.id]) {
      return { ...n, data: { ...n.data, live: liveCounts[n.id] } };
    }
    if (n.type === "meta_ad") {
      const link = metaAdLinks?.[n.id];
      return {
        ...n,
        data: {
          ...n.data,
          ...(metaAdLinkedNodeIds.has(n.id) ? { pushed_count: metaAdPushedCounts?.counts[n.id] ?? 0 } : {}),
          link_applied_at: link?.applied_at ?? null, link_error: link?.last_error ?? null, link_paused: !!link?.paused_by_journey,
          link_budget: link?.applied_budget ?? null, link_budget_type: link?.applied_budget_type ?? null, link_spend: link?.spend_amount ?? null,
          journey_budget_cap: journey?.budget_cap ?? null,
        },
      };
    }
    if (n.type === "entry" && isMarketingJourney) {
      return {
        ...n,
        data: {
          ...n.data,
          segment_type: journey?.segment_type,
          list_view_name: listViewMeta?.name,
          audience_count: audienceCount,
          onPreviewAudience: () => setAudiencePreviewOpen(true),
        },
      };
    }
    return n;
  });
  const selectedNode = renderedNodes.find((n) => n.id === selectedId) || null;

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between flex-wrap gap-2">
        <div className="flex items-center gap-3">
          <Button variant="ghost" size="icon" onClick={onBack}><ArrowLeft className="h-4 w-4" /></Button>
          <div>
            <p className="text-sm font-semibold">{journey?.name}</p>
            <div className="flex items-center gap-2 mt-0.5 flex-wrap">
              {journey?.status && <Badge className={`capitalize ${statusColors[journey.status] || statusColors.draft}`}>{journey.status}</Badge>}
              {journey?.filters?.category && journey.filters.category !== "any" && (
                <Badge variant="secondary" className="gap-1"><Users className="h-3 w-3" /> Category {journey.filters.category}</Badge>
              )}
              {isMarketingJourney && listViewMeta && (
                <Badge variant="secondary" className="gap-1"><Users className="h-3 w-3" /> {listViewMeta.name}</Badge>
              )}
            </div>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" onClick={() => setActiveTab("analytics")}>
            <BarChart3 className="h-4 w-4 mr-1.5" /> Analytics
          </Button>
          <Button variant="outline" size="sm" onClick={() => setEditDetailsOpen(true)}>
            <Pencil className="h-4 w-4 mr-1.5" /> Edit Journey
          </Button>
          <Button variant="outline" size="sm" onClick={() => cloneMutation.mutate()} disabled={cloneMutation.isPending}>
            <Copy className="h-4 w-4 mr-1.5" /> {cloneMutation.isPending ? "Cloning..." : "Clone"}
          </Button>
          <Button variant="outline" size="sm" onClick={() => saveMutation.mutate()} disabled={saveMutation.isPending}>
            <Save className="h-4 w-4 mr-1.5" /> {saveMutation.isPending ? "Saving..." : "Save"}
          </Button>
          {journey?.status === "active" ? (
            <Button size="sm" variant="secondary" onClick={() => pauseMutation.mutate()} disabled={pauseMutation.isPending}>
              <Pause className="h-4 w-4 mr-1.5" /> Pause
            </Button>
          ) : journey?.status === "scheduled" ? (
            <Button size="sm" variant="secondary" onClick={() => revertToDraftMutation.mutate()} disabled={revertToDraftMutation.isPending}>
              <Undo2 className="h-4 w-4 mr-1.5" /> Scheduled — back to draft
            </Button>
          ) : (
            <Button size="sm" onClick={() => publishMutation.mutate()} disabled={publishMutation.isPending}>
              {journey?.start_date && new Date(journey.start_date).getTime() > Date.now()
                ? <Clock className="h-4 w-4 mr-1.5" />
                : <Play className="h-4 w-4 mr-1.5" />} {journey?.start_date && new Date(journey.start_date).getTime() > Date.now() ? "Schedule" : journey?.status === "paused" ? "Resume" : "Activate"}
            </Button>
          )}
        </div>
      </div>

      {journey && <JourneyHighlights journeyId={journeyId} journey={journey} metaSpend={metaSpend?.spend_total ?? 0} />}

      <Tabs value={activeTab} onValueChange={setActiveTab}>
        <TabsList>
          <TabsTrigger value="canvas">Canvas</TabsTrigger>
          <TabsTrigger value="settings">Approval, Schedule &amp; Exclusions</TabsTrigger>
          <TabsTrigger value="analytics">Analytics</TabsTrigger>
          <TabsTrigger value="members">Members</TabsTrigger>
        </TabsList>

        <TabsContent value="canvas" className="space-y-3">
          <div className="flex h-[32rem] rounded-md border overflow-hidden">
            <div className="flex-1 relative">
              <ReactFlow
                nodes={renderedNodes}
                edges={edges}
                onNodesChange={onNodesChange}
                onEdgesChange={onEdgesChange}
                onConnect={onConnect}
                onNodeClick={(_, node) => setSelectedId(node.id)}
                onPaneClick={() => setSelectedId(null)}
                nodeTypes={journeyNodeTypes}
                fitView
                fitViewOptions={{ maxZoom: 1 }}
              >
                <Background />
                <Controls />
                <MiniMap pannable zoomable className="hidden md:block" />
                <Panel position="top-left">
                  <div className="flex gap-1 bg-background border rounded-lg p-1 shadow-sm">
                    <Button variant="ghost" size="sm" disabled title="Already on the canvas — every journey has exactly one Entry node">
                      <Users className="h-4 w-4 mr-1" /> Entry
                    </Button>
                    <Button variant="ghost" size="sm" onClick={() => addNode("message")} title="Message Node">
                      <MessageCircleMore className="h-4 w-4 mr-1" /> Message
                    </Button>
                    <Button variant="ghost" size="sm" onClick={() => addNode("delay")} title="Delay Node">
                      <Clock className="h-4 w-4 mr-1" /> Delay
                    </Button>
                    <Button variant="ghost" size="sm" onClick={() => addNode("decision")} title="Decision Node">
                      <GitBranch className="h-4 w-4 mr-1" /> Decision
                    </Button>
                    <Button variant="ghost" size="sm" onClick={() => addNode("message_response")} title="Message Response Node">
                      <MessageCircle className="h-4 w-4 mr-1" /> Message Response
                    </Button>
                    <Button variant="ghost" size="sm" disabled title="Coming soon — no Mailchimp integration yet">
                      <Tag className="h-4 w-4 mr-1" /> Mailchimp Tag
                    </Button>
                    <Button variant="ghost" size="sm" onClick={() => addNode("meta_ad")} title="Meta Ad Node">
                      <Megaphone className="h-4 w-4 mr-1" /> Meta Ad
                    </Button>
                    {engineFeatures.has("ad_response") && (
                      <Button variant="ghost" size="sm" onClick={() => addNode("ad_response")} title="Ad Response Node">
                        <UserCheck className="h-4 w-4 mr-1" /> Ad Response
                      </Button>
                    )}
                    <Button variant="ghost" size="sm" onClick={() => addNode("exit")} title="Exit Node">
                      <LogOut className="h-4 w-4 mr-1" /> Exit
                    </Button>
                  </div>
                </Panel>
              </ReactFlow>
            </div>
            {selectedNode && (
              <NodePropertyPanel
                node={selectedNode}
                templates={templates}
                adSets={adSets}
                metaAdLinkedNodeIds={metaAdLinkedNodeIds}
                engineFeatures={engineFeatures}
                adsByAdSet={metaFeatures.has("ad_insights") ? adsByAdSet : undefined}
                onFetchLeads={setLeadsAd}
                onViewPerformance={setPerformanceAd}
                journeyWindow={{ start_date: journey?.start_date, end_date: journey?.end_date, budget_cap: journey?.budget_cap }}
                metaAdLinks={metaAdLinks}
                adSetSharing={adSetSharing}
                onApplyMetaSchedule={(id) => applyMetaScheduleMutation.mutate(id)}
                applyingMetaSchedule={applyMetaScheduleMutation.isPending}
                nodes={nodes}
                edges={edges}
                liveCounts={liveCounts}
                onChange={updateNodeData}
                onDelete={deleteNode}
                onClose={() => setSelectedId(null)}
              />
            )}
          </div>
          <p className="text-xs text-muted-foreground">Drag from a node's bottom handle to another node's top handle to connect steps. Decision and response nodes have two outputs (No on the left, Yes on the right).</p>
          {engineFeatures.has("entry_side_ads") && branches.sideAds.length > 0 && (
            <p className="text-xs text-muted-foreground">A Meta Ad connected straight to Entry runs alongside the message path: every contact in the journey is added to its audience.</p>
          )}
          {branches.ignored.length > 0 && (
            <p className="text-xs text-amber-700">Only one message path can start at Entry. The other steps connected directly to Entry will not run; chain them one after another instead.</p>
          )}
        </TabsContent>

        <TabsContent value="settings">
          {journey && <JourneySettingsPanel journeyId={journeyId} journey={journey} />}
        </TabsContent>

        <TabsContent value="members">
          <JourneyMembers journeyId={journeyId} />
        </TabsContent>

        <TabsContent value="analytics">
          {journey && (
            <JourneyAnalyticsTab
              journeyId={journeyId}
              journeyName={journey.name}
              canvasData={journey.canvas_data as unknown as React.ComponentProps<typeof JourneyAnalyticsTab>["canvasData"]}
              enrolledCount={journey.enrolled_count}
              completedCount={journey.completed_count}
            />
          )}
        </TabsContent>
      </Tabs>

      {journey && (
        <EditJourneyDetailsDialog
          open={editDetailsOpen}
          onOpenChange={setEditDetailsOpen}
          journeyId={journeyId}
          currentName={journey.name}
          currentSegmentType={journey.segment_type || "retailers"}
          currentListViewId={journey.filters?.list_view_id || ""}
          currentCategory={journey.filters?.category || "any"}
          currentObjective={journey.objective}
          currentStartDate={journey.start_date}
          currentEndDate={journey.end_date}
          currentBudgetCap={journey.budget_cap}
          currentDescription={journey.description}
        />
      )}
      <ViewLeadsDialog ad={leadsAd} onOpenChange={(open) => !open && setLeadsAd(null)} />
      <ViewPerformanceDialog ad={performanceAd} onOpenChange={(open) => !open && setPerformanceAd(null)} />
      {isMarketingJourney && listViewId && (
        <JourneyAudiencePreviewDialog
          open={audiencePreviewOpen}
          onOpenChange={setAudiencePreviewOpen}
          listViewId={listViewId}
          listViewName={listViewMeta?.name}
        />
      )}
    </div>
  );
}
