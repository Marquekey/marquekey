import { z } from "zod";

export const PLAN_KINDS = ["license", "reseller"] as const;
export const planKindSchema = z.enum(PLAN_KINDS);
export type PlanKind = z.infer<typeof planKindSchema>;

export const LICENSE_STATUSES = ["active", "suspended", "revoked"] as const;
export const licenseStatusSchema = z.enum(LICENSE_STATUSES);
export type LicenseStatus = z.infer<typeof licenseStatusSchema>;

export const LICENSE_SUSPENSION_REASONS = ["manual", "dispute", "dunning", "refund"] as const;
export const licenseSuspensionReasonSchema = z.enum(LICENSE_SUSPENSION_REASONS);
export type LicenseSuspensionReason = z.infer<typeof licenseSuspensionReasonSchema>;

export const ACTIVATION_STATUSES = ["active", "deactivated"] as const;
export const activationStatusSchema = z.enum(ACTIVATION_STATUSES);
export type ActivationStatus = z.infer<typeof activationStatusSchema>;

export const SERVER_STATUSES = ["active", "suspended", "ended", "revoked"] as const;
export const serverStatusSchema = z.enum(SERVER_STATUSES);
export type ServerStatus = z.infer<typeof serverStatusSchema>;

export const REFRESH_REASONS = [
  ...LICENSE_SUSPENSION_REASONS,
  "contract_ended",
  "deactivated",
  "epoch_conflict",
  "revoked",
  "superseded",
  "vendor_closed",
  "lease_not_found",
  "request_expired",
] as const;
export const refreshReasonSchema = z.enum(REFRESH_REASONS);
export type RefreshReason = z.infer<typeof refreshReasonSchema>;
