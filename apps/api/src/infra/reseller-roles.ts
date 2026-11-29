import type { ResellerMemberRole } from "@marquekey/db/enterprise/resellers";
import type { Role } from "@marquekey/platform/roles";

export const RESELLER_ROLE_EQUIVALENTS: Record<ResellerMemberRole, Exclude<Role, "owner" | "developer" | "none">> = {
  reseller_admin: "admin",
  reseller_sales: "sales",
  reseller_support: "support",
  reseller_viewer: "viewer",
};
