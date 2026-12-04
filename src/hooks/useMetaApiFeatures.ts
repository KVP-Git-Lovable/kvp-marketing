import { useQuery } from "@tanstack/react-query";
import { invokeMetaApi } from "@/lib/metaInvoke";

/** What the deployed Meta function can do. New buttons stay hidden until it has been deployed. */
export function useMetaApiFeatures(): Set<string> {
  const { data } = useQuery({
    queryKey: ["meta-api-features"],
    staleTime: 5 * 60_000,
    retry: false,
    queryFn: async () => {
      try {
        const res = await invokeMetaApi<{ meta_features?: string[] }>("features");
        return res.meta_features || [];
      } catch {
        return [];
      }
    },
  });
  return new Set(data || []);
}
