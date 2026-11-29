import { useQuery } from "@tanstack/react-query";
import { brandQuery } from "./queries.ts";

export type SiteTextKey = "store.headline" | "store.subtitle" | "store.footer" | "store.closed";

export function useSiteText(key: SiteTextKey): string | null {
  const value = useQuery(brandQuery).data?.texts[key];
  return value ? value : null;
}
