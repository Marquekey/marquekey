import { queryOptions } from "@tanstack/react-query";
import { api } from "../infra/api.ts";
import { type Page, pagedQuery } from "../infra/paged.ts";

export interface PlatformToken {
  id: string;
  name: string;
  prefix: string;
  status: "active" | "expired" | "revoked";
  expiresAt: string;
  lastUsedAt: string | null;
}

export interface Provider {
  provider: "github" | "google";
  clientId: string | null;
  isConfigured: boolean;
  redirectUrl: string;
}

export const PLATFORM_TOKENS_KEY = ["platform-tokens"] as const;
const SOCIAL_PROVIDERS_KEY = ["social-providers"] as const;

export const platformTokensQuery = pagedQuery<PlatformToken>(PLATFORM_TOKENS_KEY, "/v1/platform-tokens");

export const socialProvidersQuery = queryOptions({
  queryKey: SOCIAL_PROVIDERS_KEY,
  queryFn: () => api<Page<Provider>>("GET", "/v1/social-providers"),
});
