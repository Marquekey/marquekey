import { queryOptions } from "@tanstack/react-query";
import { api } from "../infra/api.ts";

export interface SignupOptions {
  isAvailable: boolean;
  turnstileSiteKey: string | null;
  credentialRules: { minLength: number };
}

export const signupOptionsQuery = queryOptions({
  queryKey: ["cloud-signup"],
  queryFn: () => api<SignupOptions>("GET", "/v1/cloud/signup"),
  retry: false,
  retryOnMount: false,
  staleTime: 60_000,
});
