import { pagedQuery } from "../infra/paged.ts";

export interface Domain {
  id: string;
  hostname: string;
  status: "pending" | "verified";
  verificationRecord: { type: "TXT"; name: string; value: string };
  lastCheckedAt: string | null;
}

export const DOMAINS_KEY = ["domains"] as const;

export const domainsQuery = pagedQuery<Domain>(DOMAINS_KEY, "/v1/domains");
