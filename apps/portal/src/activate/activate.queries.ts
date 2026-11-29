import { queryOptions } from "@tanstack/react-query";
import { api } from "../infra/api.ts";

export interface ActivationLinkPage {
  code: string;
  product: { slug: string; name: string };
  planName: string;
  expiresAt: string;
  deepLink: string | null;
}

const UNSAFE_PROTOCOLS = new Set(["javascript:", "data:", "vbscript:", "file:", "blob:", "http:", "https:"]);

export function deepLinkHref(link: string | null): string | null {
  if (link === null || /[\p{Cc}\s]/u.test(link)) {
    return null;
  }
  try {
    return UNSAFE_PROTOCOLS.has(new URL(link).protocol) ? null : link;
  } catch {
    return null;
  }
}

export const activationLinkQuery = (code: string) =>
  queryOptions({
    queryKey: ["activation-link", code],
    queryFn: () => api<ActivationLinkPage>("GET", `/v1/portal/activation-links/${encodeURIComponent(code)}`),
    staleTime: Number.POSITIVE_INFINITY,
    retry: false,
  });
