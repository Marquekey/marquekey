import { sql } from "drizzle-orm";
import { boolean, index, pgTable, text, uniqueIndex } from "drizzle-orm/pg-core";
import { createdAt, matches, sha256Hex, sha256HexCheck, tstz, updatedAt } from "../columns.ts";
import { sessions } from "../sessions/sessions.schema.ts";

export const LOCALE_PATTERN = "^[a-z]{2,3}(-[A-Z]{2}|-[A-Z][a-z]{3})?$";

export const users = pgTable(
  "users",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    email: text("email").notNull().unique("users_email_key"),
    emailVerified: boolean("email_verified").notNull().default(false),
    twoFactorEnabled: boolean("two_factor_enabled").notNull().default(false),
    isInstanceOperator: boolean("is_instance_operator").notNull().default(false),
    image: text("image"),
    locale: text("locale"),
    deactivatedAt: tstz("deactivated_at"),
    provisionedByConnectionId: text("provisioned_by_connection_id"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    matches(t.locale, LOCALE_PATTERN),
    index("users_unverified_updated_at").on(t.updatedAt).where(sql`not ${t.emailVerified}`),
  ],
);

export const accounts = pgTable(
  "accounts",
  {
    id: text("id").primaryKey(),
    accountId: text("account_id").notNull(),
    providerId: text("provider_id").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    accessToken: text("access_token"),
    refreshToken: text("refresh_token"),
    idToken: text("id_token"),
    accessTokenExpiresAt: tstz("access_token_expires_at"),
    refreshTokenExpiresAt: tstz("refresh_token_expires_at"),
    scope: text("scope"),
    password: text("password"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("accounts_user_id").on(t.userId),
    uniqueIndex("accounts_provider_account").on(t.providerId, t.accountId),
  ],
);

export const verifications = pgTable(
  "verifications",
  {
    id: text("id").primaryKey(),
    identifier: text("identifier").notNull(),
    value: text("value").notNull(),
    expiresAt: tstz("expires_at").notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("verifications_identifier").on(t.identifier)],
);

export const emailChangeRequests = pgTable(
  "email_change_requests",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    sessionId: text("session_id")
      .notNull()
      .references(() => sessions.id, { onDelete: "cascade" }),
    newEmail: text("new_email").notNull(),
    tokenHash: sha256Hex("token_hash").notNull().unique("email_change_requests_token_hash_key"),
    expiresAt: tstz("expires_at").notNull(),
    createdAt: createdAt(),
  },
  (t) => [index("email_change_requests_user_id").on(t.userId), sha256HexCheck(t.tokenHash)],
);
