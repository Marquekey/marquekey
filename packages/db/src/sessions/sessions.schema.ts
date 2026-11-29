import { LIVE_OR_TEST_MODES } from "@marquekey/contracts/primitives";
import { sql } from "drizzle-orm";
import { boolean, check, index, pgTable, text } from "drizzle-orm/pg-core";
import { createdAt, isOneOf, sha256Hex, sha256HexCheck, tenantFk, tstz, updatedAt } from "../columns.ts";
import { ssoConnections } from "../enterprise/sso/sso.schema.ts";
import { users } from "../users/users.schema.ts";
import { vendors } from "../vendors/vendors.schema.ts";

export const AUTH_METHODS = ["password", "passkey", "github", "google", "sso"] as const;
export type AuthMethod = (typeof AUTH_METHODS)[number];

export const SESSION_KINDS = ["web", "cli"] as const;
export type SessionKind = (typeof SESSION_KINDS)[number];

export const sessions = pgTable(
  "sessions",
  {
    id: text("id").primaryKey(),
    token: text("token").notNull().unique("sessions_token_key"),
    kind: text("kind", { enum: SESSION_KINDS }).notNull().default("web"),
    cliTokenHash: sha256Hex("cli_token_hash").unique("sessions_cli_token_hash_key"),
    modeMax: text("mode_max", { enum: LIVE_OR_TEST_MODES }),
    vendorId: text("vendor_id"),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    expiresAt: tstz("expires_at").notNull(),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    authMethod: text("auth_method", { enum: AUTH_METHODS }).notNull(),
    secondFactorAt: tstz("second_factor_at"),
    authenticatedAt: tstz("authenticated_at").notNull(),
    reauthenticatedAt: tstz("reauthenticated_at"),
    reauthMethod: text("reauth_method", { enum: AUTH_METHODS }),
    ssoConnectionId: text("sso_connection_id"),
    idpMfa: boolean("idp_mfa").notNull().default(false),
    lastActiveAt: tstz("last_active_at").notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    tenantFk([t.vendorId], [vendors.id]),
    tenantFk([t.vendorId, t.ssoConnectionId], [ssoConnections.vendorId, ssoConnections.id]).onDelete("cascade"),
    index("sessions_user_id").on(t.userId),
    index("sessions_vendor_id").on(t.vendorId),
    index("sessions_sso_connection_id").on(t.ssoConnectionId),
    isOneOf(t.kind, SESSION_KINDS),
    isOneOf(t.modeMax, LIVE_OR_TEST_MODES),
    check("sessions_cli_token", sql`(${t.kind} = 'cli') = (${t.cliTokenHash} is not null)`),
    check("sessions_cli_mode_max", sql`(${t.kind} = 'cli') = (${t.modeMax} is not null)`),
    check("sessions_cli_vendor", sql`${t.kind} = 'web' or ${t.vendorId} is not null`),
    sha256HexCheck(t.cliTokenHash),
    check(
      "sessions_sso_connection",
      sql`(${t.authMethod} = 'sso') = (${t.ssoConnectionId} is not null and ${t.vendorId} is not null)`,
    ),
  ],
);
