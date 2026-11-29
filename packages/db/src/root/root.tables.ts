import { sql } from "drizzle-orm";
import { bigint, index, integer, jsonb, pgTable, primaryKey, text } from "drizzle-orm/pg-core";
import {
  bothOrNeither,
  bytea,
  compositePublicKeyCheck,
  createdAt,
  isOneOf,
  matches,
  prefixedPublicKeyCheck,
  publicKeyKid,
  sha256Hex,
  sha256HexCheck,
  tstz,
  updatedAt,
} from "../columns.ts";

const ROOT_MODES = ["test", "live"] as const;

export const ROOT_SIGNATURE_TYPES = ["issuer+jwt", "revocation+jwt", "brand+jwt"] as const;
export type RootSignatureType = (typeof ROOT_SIGNATURE_TYPES)[number];

export const ROOT_CLIENT_SLUG_PATTERN = "^[a-z0-9][a-z0-9-]{0,39}$";

export const ROOT_CLIENT_ASSET_SLOTS = ["logo_light", "logo_dark", "favicon", "font"] as const;
export type RootClientAssetSlot = (typeof ROOT_CLIENT_ASSET_SLOTS)[number];
export type RootClientAssets = Partial<Record<RootClientAssetSlot, string>>;

export const rootUsers = pgTable("users", {
  id: text("id").primaryKey(),
  email: text("email").notNull().unique(),
  passwordHash: text("password_hash").notNull(),
  createdAt: createdAt(),
});

export const rootSessions = pgTable(
  "sessions",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => rootUsers.id, { onDelete: "cascade" }),
    tokenHash: sha256Hex("token_hash").notNull().unique(),
    expiresAt: tstz("expires_at").notNull(),
    createdAt: createdAt(),
  },
  (t) => [sha256HexCheck(t.tokenHash)],
);

export const rootKeys = pgTable(
  "root_keys",
  {
    kid: publicKeyKid("public_key", { prefixed: true }).primaryKey(),
    vendorId: text("vendor_id").notNull(),
    productId: text("product_id").notNull(),
    mode: text("mode", { enum: ROOT_MODES }).notNull(),
    publicKey: text("public_key").notNull(),
    privateKey: text("private_key").notNull(),
    subs: text("subs").array().notNull().default(sql`'{}'::text[]`),
    subKeys: jsonb("sub_keys").$type<Record<string, string>>().notNull().default({}),
    revocation: text("revocation"),
    revocationSeq: bigint("revocation_seq", { mode: "number" }),
    createdAt: createdAt(),
  },
  (t) => [
    isOneOf(t.mode, ROOT_MODES),
    prefixedPublicKeyCheck(t.publicKey),
    bothOrNeither(t.revocation, t.revocationSeq),
  ],
);

export const rootSignatures = pgTable(
  "root_signatures",
  {
    id: text("id").primaryKey(),
    rootKid: text("root_kid")
      .notNull()
      .references(() => rootKeys.kid),
    typ: text("typ", { enum: ROOT_SIGNATURE_TYPES }).notNull(),
    subject: text("subject").notNull(),
    tokenSha256: sha256Hex("token_sha256").notNull(),
    signedAt: tstz("signed_at").notNull(),
    signedBy: text("signed_by")
      .notNull()
      .references(() => rootUsers.id),
  },
  (t) => [isOneOf(t.typ, ROOT_SIGNATURE_TYPES), sha256HexCheck(t.tokenSha256)],
);

export const rootDistributionIssuers = pgTable(
  "distribution_issuers",
  {
    kid: text("kid").primaryKey(),
    rootKid: text("root_kid")
      .notNull()
      .references(() => rootKeys.kid),
    publicKey: text("public_key").notNull(),
    privateKey: text("private_key").notNull(),
    certificate: text("certificate").notNull(),
    exp: tstz("exp").notNull(),
    createdAt: createdAt(),
  },
  (t) => [compositePublicKeyCheck(t.publicKey)],
);

export const rootClients = pgTable(
  "root_clients",
  {
    id: text("id").primaryKey(),
    slug: text("slug").notNull().unique(),
    name: text("name").notNull(),
    currentBrandVersion: integer("current_brand_version").notNull(),
    archivedAt: tstz("archived_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [matches(t.slug, ROOT_CLIENT_SLUG_PATTERN)],
);

export const rootClientBrandVersions = pgTable(
  "root_client_brand_versions",
  {
    clientId: text("client_id")
      .notNull()
      .references(() => rootClients.id, { onDelete: "cascade" }),
    version: integer("version").notNull(),
    brand: jsonb("brand").$type<Record<string, unknown>>().notNull(),
    assets: jsonb("assets").$type<RootClientAssets>().notNull().default({}),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.clientId, t.version] })],
);

export const rootClientAssets = pgTable(
  "root_client_assets",
  {
    clientId: text("client_id")
      .notNull()
      .references(() => rootClients.id, { onDelete: "cascade" }),
    sha256: sha256Hex("sha256").notNull(),
    contentType: text("content_type").notNull(),
    bytes: bytea("bytes").notNull(),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.clientId, t.sha256] }), sha256HexCheck(t.sha256)],
);

export const rootCertificates = pgTable(
  "root_certificates",
  {
    id: text("id").primaryKey(),
    rootKid: text("root_kid")
      .notNull()
      .references(() => rootKeys.kid),
    clientId: text("client_id").references(() => rootClients.id),
    issuerKid: text("issuer_kid").notNull(),
    token: text("token").notNull(),
    nbf: tstz("nbf").notNull(),
    exp: tstz("exp").notNull(),
    createdAt: createdAt(),
  },
  (t) => [index("root_certificates_client_idx").on(t.clientId), index("root_certificates_issuer_idx").on(t.issuerKid)],
);
