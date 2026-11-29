import { sql } from "drizzle-orm";
import { check, index, pgTable, primaryKey, text, unique, uniqueIndex } from "drizzle-orm/pg-core";
import {
  createdAt,
  isOneOf,
  sha256Hex,
  sha256HexCheck,
  tenantFk,
  tenantKey,
  tstz,
  updatedAt,
  vendorRef,
} from "../../columns.ts";
import { memberships } from "../../members/members.schema.ts";
import { users } from "../../users/users.schema.ts";
import { vendors } from "../../vendors/vendors.schema.ts";
import { GRANT_ROLES, roleDefinitions } from "../roles/roles.schema.ts";
import { ssoConnections } from "../sso/sso.schema.ts";

export const scimTokens = pgTable(
  "scim_tokens",
  {
    id: text("id").primaryKey(),
    vendorId: vendorRef(),
    ssoConnectionId: text("sso_connection_id").notNull(),
    tokenHash: sha256Hex("token_hash").notNull(),
    tokenPrefix: text("token_prefix").notNull(),
    createdBy: text("created_by").notNull(),
    lastUsedAt: tstz("last_used_at"),
    expiresAt: tstz("expires_at"),
    revokedAt: tstz("revoked_at"),
    createdAt: createdAt(),
  },
  (t) => [
    tenantKey(t, t.vendorId),
    unique("scim_tokens_token_hash").on(t.tokenHash),
    tenantFk([t.vendorId], [vendors.id]),
    tenantFk([t.vendorId, t.ssoConnectionId], [ssoConnections.vendorId, ssoConnections.id]).onDelete("cascade"),
    sha256HexCheck(t.tokenHash),
  ],
);

export const scimUsers = pgTable(
  "scim_users",
  {
    id: text("id").primaryKey(),
    vendorId: vendorRef(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    ssoConnectionId: text("sso_connection_id").notNull(),
    externalId: text("external_id"),
    displayName: text("display_name").notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    tenantKey(t, t.vendorId),
    unique("scim_users_vendor_user").on(t.vendorId, t.userId),
    uniqueIndex("scim_users_connection_external").on(t.ssoConnectionId, t.externalId),
    tenantFk([t.vendorId], [vendors.id]),
    tenantFk([t.vendorId, t.ssoConnectionId], [ssoConnections.vendorId, ssoConnections.id]).onDelete("cascade"),
  ],
);

export const scimGroups = pgTable(
  "scim_groups",
  {
    id: text("id").primaryKey(),
    vendorId: vendorRef(),
    ssoConnectionId: text("sso_connection_id").notNull(),
    displayName: text("display_name").notNull(),
    externalId: text("external_id"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    tenantKey(t, t.vendorId),
    uniqueIndex("scim_groups_connection_name").on(t.ssoConnectionId, sql`lower(${t.displayName})`),
    uniqueIndex("scim_groups_connection_external").on(t.ssoConnectionId, t.externalId),
    tenantFk([t.vendorId], [vendors.id]),
    tenantFk([t.vendorId, t.ssoConnectionId], [ssoConnections.vendorId, ssoConnections.id]).onDelete("cascade"),
  ],
);

export const scimGroupMembers = pgTable(
  "scim_group_members",
  {
    vendorId: vendorRef(),
    scimGroupId: text("scim_group_id").notNull(),
    userId: text("user_id").notNull(),
  },
  (t) => [
    primaryKey({ name: "scim_group_members_pk", columns: [t.scimGroupId, t.userId] }),
    index("scim_group_members_user").on(t.userId),
    tenantFk([t.vendorId], [vendors.id]),
    tenantFk([t.vendorId, t.scimGroupId], [scimGroups.vendorId, scimGroups.id]).onDelete("cascade"),
    tenantFk([t.vendorId, t.userId], [memberships.vendorId, memberships.userId]).onDelete("cascade"),
  ],
);

export const scimGroupMappings = pgTable(
  "scim_group_mappings",
  {
    id: text("id").primaryKey(),
    vendorId: vendorRef(),
    scimGroupId: text("scim_group_id").notNull(),
    role: text("role", { enum: GRANT_ROLES }),
    customRoleId: text("custom_role_id"),
    productIds: text("product_ids").array(),
    createdAt: createdAt(),
  },
  (t) => [
    tenantKey(t, t.vendorId),
    tenantFk([t.vendorId], [vendors.id]),
    tenantFk([t.vendorId, t.scimGroupId], [scimGroups.vendorId, scimGroups.id]).onDelete("cascade"),
    tenantFk([t.vendorId, t.customRoleId], [roleDefinitions.vendorId, roleDefinitions.id]),
    isOneOf(t.role, GRANT_ROLES),
    check("scim_group_mappings_one_role", sql`num_nonnulls(${t.role}, ${t.customRoleId}) = 1`),
  ],
);
