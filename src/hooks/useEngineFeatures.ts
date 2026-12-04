import { useQuery } from "@tanstack/react-query";
import { journeyActionsFetch } from "@/lib/journeyActionsFetch";

/**
 * What the deployed journey engine can run. The screens reach users before the backend functions are
 * deployed, so options the old engine would ignore stay hidden until it reports them.
 */
export function useEngineFeatures(): Set<string> {
  const { data } = useQuery({
    queryKey: ["journey-engine-features"],
    staleTime: 5 * 60_000,
    retry: false,
    queryFn: async () => {
      const res = await journeyActionsFetch({ method: "POST", body: { action: "features" } });
      if (!res.ok) return [] as string[];
      const json = await res.json();
      return Array.isArray(json.engine_features) ? (json.engine_features as string[]) : [];
    },
  });
  return new Set(data || []);
}
