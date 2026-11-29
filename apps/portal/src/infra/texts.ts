import { useQuery } from "@tanstack/react-query";
import { useParams } from "@tanstack/react-router";
import { brandQuery } from "./queries.ts";

export type SiteTextKey = "portal.headline" | "portal.footer" | "portal.closed";

export function useBrand() {
  const { slug } = useParams({ strict: false }) as { slug?: string };
  return useQuery(brandQuery(slug ?? null));
}

export function useSiteText(key: SiteTextKey): string | null {
  const value = useBrand().data?.texts[key];
  return value ? value : null;
}
