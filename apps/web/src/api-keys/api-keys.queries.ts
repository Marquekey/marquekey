import type { Mode } from "@marquekey/ui/mode-switch.tsx";
import { queryOptions } from "@tanstack/react-query";
import { api } from "../infra/api.ts";
import { pagedQuery } from "../infra/paged.ts";

export interface ApiKey {
  id: string;
  name: string;
  mode: string;
  keyPrefix: string;
  scopes: string[];
  status: "active" | "expired" | "revoked";
  expiresAt: string | null;
  lastUsedAt: string | null;
}

export const API_KEYS_KEY = ["api-keys"] as const;

export const apiKeysQuery = (mode: Mode) => pagedQuery<ApiKey>([...API_KEYS_KEY, mode], "/v1/api-keys");

export const apiKeyLimitsQuery = queryOptions({
  queryKey: [...API_KEYS_KEY, "limits"],
  queryFn: () => api<{ maxExpiresInDays: number }>("GET", "/v1/api-keys/limits"),
});
