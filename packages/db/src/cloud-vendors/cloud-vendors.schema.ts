import { sql } from "drizzle-orm";
import { boolean, check, index, integer, pgTable, text } from "drizzle-orm/pg-core";
import { createdAt, isOneOf, tenantFk, tenantKey, tstz, vendorRef } from "../columns.ts";
import { memberships } from "../members/members.schema.ts";
import { users } from "../users/users.schema.ts";
import { vendors } from "../vendors/vendors.schema.ts";

export const SUSPENSION_REASONS = ["abuse", "legal"] as const;
export type SuspensionReason = (typeof SUSPENSION_REASONS)[number];

export const vendorSuspensions = pgTable(
  "vendor_suspensions",
  {
    vendorId: vendorRef().primaryKey(),
    reason: text("reason", { enum: SUSPENSION_REASONS }).notNull(),
    note: text("note"),
    blockInstances: boolean("block_instances").notNull().default(false),
    suspendedBy: text("suspended_by").references(() => users.id, { onDelete: "set null" }),
    at: tstz("at").notNull().defaultNow(),
  },
  (t) => [
    tenantFk([t.vendorId], [vendors.id]),
    isOneOf(t.reason, SUSPENSION_REASONS),
    check("vendor_suspensions_block_instances_legal", sql`not ${t.blockInstances} or ${t.reason} = 'legal'`),
  ],
);

export const supportAccessGrants = pgTable(
  "support_access_grants",
  {
    id: text("id").primaryKey(),
    vendorId: vendorRef(),
    operatorUserId: text("operator_user_id")
      .notNull()
      .references(() => users.id),
    reason: text("reason").notNull(),
    durationHours: integer("duration_hours").notNull(),
    requestedAt: tstz("requested_at").notNull().defaultNow(),
    approvedBy: text("approved_by"),
    approvedAt: tstz("approved_at"),
    expiresAt: tstz("expires_at").notNull(),
    revokedAt: tstz("revoked_at"),
    createdAt: createdAt(),
  },
  (t) => [
    tenantKey(t, t.vendorId),
    tenantFk([t.vendorId], [vendors.id]),
    tenantFk(
      [t.vendorId, t.approvedBy],
      [memberships.vendorId, memberships.userId],
      "support_access_grants_approved_by_fk",
    ),
    check("support_access_grants_duration", sql`${t.durationHours} > 0`),
    check("support_access_grants_approval", sql`(${t.approvedBy} is null) = (${t.approvedAt} is null)`),
    index("support_access_grants_vendor_requested").on(t.vendorId, t.requestedAt),
  ],
);
