import { ROLES } from "@marquekey/platform/roles";
import { sql } from "drizzle-orm";
import { check, index, pgTable, text, uniqueIndex } from "drizzle-orm/pg-core";
import {
  createdAt,
  isOneOf,
  modeCheck,
  sha256Hex,
  sha256HexCheck,
  tenantFk,
  tenantKey,
  tstz,
  vendorRef,
} from "../columns.ts";
import { RESELLER_MEMBER_ROLES } from "../enterprise/resellers/resellers.schema.ts";
import { resellers } from "../resellers/resellers.schema.ts";
import { vendors } from "../vendors/vendors.schema.ts";

export const invitations = pgTable(
  "invitations",
  {
    id: text("id").primaryKey(),
    vendorId: vendorRef(),
    email: text("email").notNull(),
    role: text("role", { enum: ROLES }).notNull(),
    resellerId: text("reseller_id"),
    mode: text("mode"),
    resellerRole: text("reseller_role", { enum: RESELLER_MEMBER_ROLES }),
    tokenHash: sha256Hex("token_hash").notNull().unique("invitations_token_hash_key"),
    invitedBy: text("invited_by"),
    expiresAt: tstz("expires_at").notNull(),
    acceptedAt: tstz("accepted_at"),
    revokedAt: tstz("revoked_at"),
    createdAt: createdAt(),
  },
  (t) => [
    tenantKey(t, t.vendorId),
    tenantFk([t.vendorId], [vendors.id]),
    tenantFk([t.vendorId, t.mode, t.resellerId], [resellers.vendorId, resellers.mode, resellers.id]),
    modeCheck(t.mode),
    isOneOf(t.role, ROLES),
    check("invitations_reseller_role", sql`(${t.resellerId} is null) = (${t.resellerRole} is null)`),
    check("invitations_reseller_mode", sql`(${t.resellerId} is null) = (${t.mode} is null)`),
    sha256HexCheck(t.tokenHash),
    check("invitations_accepted_or_revoked", sql`${t.acceptedAt} is null or ${t.revokedAt} is null`),
    uniqueIndex("invitations_one_pending_per_email")
      .on(t.vendorId, sql`lower(${t.email})`, sql`coalesce(${t.resellerId}, '')`)
      .where(sql`${t.acceptedAt} is null and ${t.revokedAt} is null`),
    index("invitations_pending_expires_at").on(t.expiresAt).where(sql`${t.acceptedAt} is null`),
  ],
);
