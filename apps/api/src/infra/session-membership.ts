export interface SessionMembership {
  kind: "vendor" | "reseller";
  vendorId: string;
  resellerId: string | null;
  role: string;
  isVendorCreator: boolean;
  sessionMaxAgeHours: number | null;
  sessionIdleMinutes: number | null;
  ssoRequired: boolean;
}
