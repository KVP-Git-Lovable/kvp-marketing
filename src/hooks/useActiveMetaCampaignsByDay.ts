import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { campaignsByDay, type CalendarCampaign } from "@/lib/metaCampaignDays";

/**
 * Campaigns that are fully running (the campaign, one of its ad sets and one ad in it all active),
 * placed on the calendar days their own dates cover. Read-only, across the connected ad accounts.
 */
export function useActiveMetaCampaignsByDay(days: Date[]) {
  return useQuery({
    queryKey: ["active-meta-campaigns-by-day", days.length ? days[0].toISOString() : null],
    enabled: days.length > 0,
    queryFn: async (): Promise<Map<string, CalendarCampaign[]>> => {
      const { data: campaigns, error } = await supabase
        .from("meta_campaigns").select("id, name, start_date, end_date").eq("status", "active");
      if (error) throw error;
      if (!campaigns?.length) return new Map();
      const { data: adSets, error: setError } = await supabase
        .from("meta_ad_sets").select("id, campaign_id").in("campaign_id", campaigns.map((c) => c.id)).eq("status", "active");
      if (setError) throw setError;
      if (!adSets?.length) return new Map();
      const { data: ads, error: adError } = await supabase
        .from("meta_ads").select("ad_set_id").in("ad_set_id", adSets.map((a) => a.id)).eq("status", "active");
      if (adError) throw adError;
      const setsWithAds = new Set((ads || []).map((a) => a.ad_set_id));
      const running = new Set(adSets.filter((a) => setsWithAds.has(a.id)).map((a) => a.campaign_id));
      return campaignsByDay(campaigns.filter((c) => running.has(c.id)), days);
    },
  });
}
