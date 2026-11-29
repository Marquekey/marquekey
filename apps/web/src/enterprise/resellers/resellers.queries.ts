import { pagedQuery } from "../../infra/paged.ts";

export type ResellerStatus = "pending_certificate" | "active" | "suspended" | "ended";

export type ResellerMemberRole = "reseller_admin" | "reseller_sales" | "reseller_support" | "reseller_viewer";

interface ResellerCeiling {
  features: string[];
  limits: Record<string, number>;
  mdl?: number;
  mac?: number;
}

export interface Reseller {
  id: string;
  productId: string;
  mode: string;
  slug: string;
  name: string;
  topology: "tenant" | "server";
  status: ResellerStatus;
  vendorAccess: "aggregate" | "full";
  ceiling: ResellerCeiling;
  planId: string | null;
  srcHostId: string | null;
  reportPullUrl: string | null;
  contactEmail: string;
  createdAt: string;
  issuer: { kid: string; status: string; nbf: string | null; exp: string | null } | null;
  cutoffAt: string | null;
}

export interface ResellerMember {
  userId: string;
  email: string;
  name: string;
  role: ResellerMemberRole;
  createdAt: string;
}

export type EmissionReportStatus = "valid" | "invalid" | "superseded";

export type EmissionReportSource = "generated" | "uploaded" | "pulled";

export interface EmissionReport {
  id: string;
  resellerId: string;
  period: string;
  source: EmissionReportSource;
  status: EmissionReportStatus;
  failureCode: string | null;
  issuerKid: string;
  verifiedAt: string | null;
  createdAt: string;
  data: {
    licenses: { active: number; suspended: number; createdInPeriod: number; endedInPeriod: number };
    activations: { active: number; createdInPeriod: number };
  } | null;
}

export interface ResellerInvitation {
  id: string;
  email: string;
  role: ResellerMemberRole;
  status: string;
}

export const RESELLERS_KEY = ["resellers"] as const;

export const resellersQuery = (mode: string) => pagedQuery<Reseller>([...RESELLERS_KEY, "list", mode], "/v1/resellers");

export const resellerMembersQuery = (id: string) =>
  pagedQuery<ResellerMember>([...RESELLERS_KEY, "members", id], `/v1/resellers/${id}/members`);

export const emissionReportsQuery = (id: string) =>
  pagedQuery<EmissionReport>([...RESELLERS_KEY, "emission-reports", id], `/v1/resellers/${id}/emission-reports`);

export const resellerInvitationsQuery = (id: string) =>
  pagedQuery<ResellerInvitation>([...RESELLERS_KEY, "invitations", id], `/v1/resellers/${id}/invitations`);
