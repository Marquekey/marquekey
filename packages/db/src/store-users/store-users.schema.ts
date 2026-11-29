import { sql } from "drizzle-orm";
import { boolean, index, pgTable, primaryKey, text, uniqueIndex } from "drizzle-orm/pg-core";
import {
  createdAt,
  encrypted,
  encryptedCheck,
  expiresAfterCreation,
  isOneOf,
  matches,
  modeCheck,
  modeColumn,
  sha256Hex,
  sha256HexCheck,
  tenantFk,
  tenantKey,
  tstz,
  updatedAt,
  vendorRef,
} from "../columns.ts";
import { LOCALE_PATTERN } from "../users/users.schema.ts";
import { vendors } from "../vendors/vendors.schema.ts";

export const STORE_SOCIAL_PROVIDERS = ["google", "github"] as const;
export type StoreSocialProvider = (typeof STORE_SOCIAL_PROVIDERS)[number];

export const storeCustomers = pgTable(
  "store_customers",
  {
    id: text("id").primaryKey(),
    vendorId: vendorRef(),
    mode: modeColumn(),
    email: text("email").notNull(),
    emailVerifiedAt: tstz("email_verified_at"),
    name: text("name"),
    locale: text("locale").notNull(),
    googleSub: text("google_sub"),
    githubId: text("github_id"),
    createdAt: createdAt(),
    deletedAt: tstz("deleted_at"),
  },
  (t) => [
    tenantKey(t, t.vendorId, t.mode),
    modeCheck(t.mode),
    tenantFk([t.vendorId], [vendors.id]),
    matches(t.locale, LOCALE_PATTERN),
    uniqueIndex("store_customers_email").on(t.vendorId, t.mode, sql`lower(${t.email})`),
    uniqueIndex("store_customers_google_sub")
      .on(t.vendorId, t.mode, t.googleSub)
      .where(sql`${t.googleSub} is not null`),
    uniqueIndex("store_customers_github_id").on(t.vendorId, t.mode, t.githubId).where(sql`${t.githubId} is not null`),
  ],
);

export const storeSessions = pgTable(
  "store_sessions",
  {
    id: text("id").primaryKey(),
    vendorId: vendorRef(),
    mode: modeColumn(),
    storeCustomerId: text("store_customer_id").notNull(),
    tokenHash: sha256Hex("token_hash").notNull().unique("store_sessions_token_hash_key"),
    expiresAt: tstz("expires_at").notNull(),
    ipTruncated: text("ip_truncated"),
    userAgent: text("user_agent"),
    createdAt: createdAt(),
  },
  (t) => [
    tenantKey(t, t.vendorId, t.mode),
    modeCheck(t.mode),
    tenantFk([t.vendorId], [vendors.id]),
    tenantFk(
      [t.vendorId, t.mode, t.storeCustomerId],
      [storeCustomers.vendorId, storeCustomers.mode, storeCustomers.id],
    ).onDelete("cascade"),
    sha256HexCheck(t.tokenHash),
    expiresAfterCreation(t.expiresAt, t.createdAt),
    index("store_sessions_store_customer").on(t.vendorId, t.mode, t.storeCustomerId),
    index("store_sessions_expires").on(t.expiresAt),
  ],
);

export const storeMagicLinks = pgTable(
  "store_magic_links",
  {
    tokenHash: sha256Hex("token_hash").primaryKey(),
    vendorId: vendorRef(),
    mode: modeColumn(),
    email: text("email").notNull(),
    expiresAt: tstz("expires_at").notNull(),
    usedAt: tstz("used_at"),
    createdAt: createdAt(),
  },
  (t) => [
    modeCheck(t.mode),
    tenantFk([t.vendorId], [vendors.id]),
    sha256HexCheck(t.tokenHash),
    expiresAfterCreation(t.expiresAt, t.createdAt),
    index("store_magic_links_expires").on(t.expiresAt),
  ],
);

export const storeSocialProviders = pgTable(
  "store_social_providers",
  {
    vendorId: vendorRef(),
    provider: text("provider", { enum: STORE_SOCIAL_PROVIDERS }).notNull(),
    clientId: text("client_id").notNull(),
    clientSecretEnc: encrypted("client_secret_enc").notNull(),
    enabled: boolean("enabled").notNull().default(false),
    updatedAt: updatedAt(),
  },
  (t) => [
    primaryKey({ name: "store_social_providers_pk", columns: [t.vendorId, t.provider] }),
    tenantFk([t.vendorId], [vendors.id]),
    isOneOf(t.provider, STORE_SOCIAL_PROVIDERS),
    encryptedCheck(t.clientSecretEnc),
  ],
);
