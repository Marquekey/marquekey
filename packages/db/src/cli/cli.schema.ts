import { LIVE_OR_TEST_MODES } from "@marquekey/contracts/primitives";
import { sql } from "drizzle-orm";
import { check, index, pgTable, text, uniqueIndex } from "drizzle-orm/pg-core";
import {
  createdAt,
  expiresAfterCreation,
  isOneOf,
  matches,
  sha256Hex,
  sha256HexCheck,
  tenantFk,
  tstz,
} from "../columns.ts";
import { users } from "../users/users.schema.ts";
import { vendors } from "../vendors/vendors.schema.ts";

export const CLI_LOGIN_KINDS = ["login", "reauth"] as const;
export type CliLoginKind = (typeof CLI_LOGIN_KINDS)[number];

export const CLI_LOGIN_STATUSES = ["pending", "approved", "denied", "redeemed"] as const;
export type CliLoginStatus = (typeof CLI_LOGIN_STATUSES)[number];

export const CLI_USER_CODE_LETTERS = "BCDFGHJKLMNPQRSTVWXZ";
export const CLI_USER_CODE_LENGTH = 8;

export const cliLogins = pgTable(
  "cli_logins",
  {
    id: text("id").primaryKey(),
    kind: text("kind", { enum: CLI_LOGIN_KINDS }).notNull().default("login"),
    vendorId: text("vendor_id"),
    secretHash: sha256Hex("secret_hash").unique("cli_logins_secret_hash_key"),
    cliSessionId: text("cli_session_id"),
    userCode: text("user_code").notNull(),
    clientName: text("client_name").notNull(),
    clientVersion: text("client_version").notNull(),
    hostname: text("hostname").notNull(),
    os: text("os").notNull(),
    arch: text("arch").notNull(),
    ipTruncated: text("ip_truncated"),
    requestedMode: text("requested_mode", { enum: LIVE_OR_TEST_MODES }).notNull(),
    status: text("status", { enum: CLI_LOGIN_STATUSES }).notNull(),
    approvedBy: text("approved_by").references(() => users.id, { onDelete: "cascade" }),
    approvedSessionId: text("approved_session_id"),
    approvedAt: tstz("approved_at"),
    lastPolledAt: tstz("last_polled_at"),
    expiresAt: tstz("expires_at").notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    tenantFk([t.vendorId], [vendors.id]),
    uniqueIndex("cli_logins_pending_user_code").on(t.userCode).where(sql`${t.status} = 'pending'`),
    index("cli_logins_expires_at").on(t.expiresAt),
    index("cli_logins_vendor_id").on(t.vendorId),
    index("cli_logins_cli_session_id").on(t.cliSessionId),
    isOneOf(t.kind, CLI_LOGIN_KINDS),
    check(
      "cli_logins_kind_shape",
      sql`(${t.kind} = 'login') = (${t.secretHash} is not null and ${t.cliSessionId} is null)`,
    ),
    isOneOf(t.status, CLI_LOGIN_STATUSES),
    isOneOf(t.requestedMode, LIVE_OR_TEST_MODES),
    sha256HexCheck(t.secretHash),
    matches(t.userCode, `^[${CLI_USER_CODE_LETTERS}]{${CLI_USER_CODE_LENGTH}}$`),
    expiresAfterCreation(t.expiresAt, t.createdAt),
    check(
      "cli_logins_approval",
      sql`(${t.status} in ('approved', 'redeemed')) = (${t.vendorId} is not null and ${t.approvedBy} is not null and ${t.approvedAt} is not null)`,
    ),
  ],
);
