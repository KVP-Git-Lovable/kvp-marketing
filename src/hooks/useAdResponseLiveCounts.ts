import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import type { LiveCounts } from "./useMessageResponseLiveCounts";
import type { GraphNode } from "@/lib/journeyResponseTargets";

/** Yes/No counts for each Ad Response step, from the outcome the journey engine records on it. */
export function useAdResponseLiveCounts(journeyId: string | undefined, nodes: GraphNode[]) {
  const nodeIds = nodes.filter((n) => n.type === "ad_response").map((n) => n.id);
  return useQuery({
    queryKey: ["ar-live-counts", journeyId, nodeIds.join(",")],
    enabled: !!journeyId && nodeIds.length > 0,
    refetchInterval: 30000,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("journey_message_log").select("node_id, status")
        .eq("journey_id", journeyId!).eq("channel", "ad_response").in("node_id", nodeIds);
      if (error) throw error;
      const result: Record<string, LiveCounts> = Object.fromEntries(nodeIds.map((id) => [id, { yes: 0, no: 0 }]));
      for (const row of data || []) {
        const bucket = result[row.node_id as string];
        if (!bucket) continue;
        if (row.status === "submitted") bucket.yes++;
        else if (row.status === "not_submitted") bucket.no++;
      }
      return result;
    },
  });
}
