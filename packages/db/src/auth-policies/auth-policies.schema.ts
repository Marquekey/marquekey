import { sql } from "drizzle-orm";
import { boolean, check, integer, pgTable } from "drizzle-orm/pg-core";
import { tenantFk, updatedAt, vendorRef } from "../columns.ts";
import { vendors } from "../vendors/vendors.schema.ts";

export const authPolicies = pgTable(
  "auth_policies",
  {
    vendorId: vendorRef().primaryKey(),
    sessionMaxAgeHours: integer("session_max_age_hours"),
    sessionIdleMinutes: integer("session_idle_minutes"),
    ssoRequired: boolean("sso_required").notNull().default(false),
    updatedAt: updatedAt(),
  },
  (t) => [
    tenantFk([t.vendorId], [vendors.id]),
    check("auth_policies_max_age", sql`${t.sessionMaxAgeHours} is null or ${t.sessionMaxAgeHours} > 0`),
    check("auth_policies_idle", sql`${t.sessionIdleMinutes} is null or ${t.sessionIdleMinutes} > 0`),
  ],
);
