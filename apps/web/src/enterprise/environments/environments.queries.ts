import type { Mode } from "@marquekey/ui/mode-switch.tsx";
import { queryOptions } from "@tanstack/react-query";
import { api } from "../../infra/api.ts";

export interface Environment {
  slug: string;
  mode: Mode;
  productId: string;
  name: string;
  color: string;
  publicKey: string | null;
  archivedAt: string | null;
  createdAt: string;
}

export const ENVIRONMENTS_KEY = ["environments"] as const;

export const environmentsQuery = (vendorId: string) =>
  queryOptions({
    queryKey: [...ENVIRONMENTS_KEY, vendorId],
    queryFn: () => api<{ data: Environment[] }>("GET", "/v1/environments"),
    select: (page) => page.data,
    staleTime: 60_000,
  });

export function environmentHeaders(environment: Pick<Environment, "mode">) {
  return { "marquekey-mode": environment.mode };
}

export function switchableEnvironments(
  environments: readonly Environment[],
  productId: string | null,
  current: Mode,
): Environment[] {
  const seen = new Set<Mode>();
  return environments.filter((environment) => {
    const isOffered =
      environment.mode === current ||
      (environment.archivedAt === null && (productId === null || environment.productId === productId));
    if (!isOffered || seen.has(environment.mode)) {
      return false;
    }
    seen.add(environment.mode);
    return true;
  });
}

export function slugOfName(name: string, maxLength: number) {
  return name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, maxLength)
    .replace(/-+$/, "");
}
