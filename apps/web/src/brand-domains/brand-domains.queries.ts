import { queryOptions } from "@tanstack/react-query";
import { api } from "../infra/api.ts";
import type { HostCertificate } from "../infra/certificate-state.tsx";
import type { Page } from "../infra/paged.ts";

export const DOMAIN_PURPOSES = ["store", "portal", "email"] as const;
export type DomainPurpose = (typeof DOMAIN_PURPOSES)[number];

export interface DnsRecord {
  type: "TXT" | "CNAME";
  name: string;
  value: string;
}

export interface BrandDomain {
  id: string;
  brandId: string;
  host: string;
  purpose: DomainPurpose;
  source: "dns" | "installer";
  status: "pending" | "verified" | "failing" | "failed";
  verificationRecord: DnsRecord | null;
  routingRecord: DnsRecord;
  lastCheckedAt: string | null;
  graceUntil: string | null;
  certificate: HostCertificate | null;
}

export const BRAND_DOMAINS_KEY = ["brand-domains"] as const;

export function brandDomainsQuery(brandId: string) {
  return queryOptions({
    queryKey: [...BRAND_DOMAINS_KEY, brandId],
    queryFn: async () => (await api<Page<BrandDomain>>("GET", `/v1/brands/${brandId}/domains?limit=10`)).data,
  });
}
