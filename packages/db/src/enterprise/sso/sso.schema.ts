import { sql } from "drizzle-orm";
import { boolean, check, index, jsonb, pgTable, primaryKey, text, uniqueIndex } from "drizzle-orm/pg-core";
import {
  createdAt,
  encrypted,
  encryptedCheck,
  expiresAfterCreation,
  isOneOf,
  sha256Hex,
  sha256HexCheck,
  tenantFk,
  tenantKey,
  tstz,
  vendorRef,
} from "../../columns.ts";
import { domains } from "../../domains/domains.schema.ts";
import { memberships } from "../../members/members.schema.ts";
import { users } from "../../users/users.schema.ts";
import { vendors } from "../../vendors/vendors.schema.ts";

export const SSO_PROTOCOLS = ["oidc", "saml"] as const;
export type SsoProtocol = (typeof SSO_PROTOCOLS)[number];

export const SSO_CONNECTION_STATUSES = ["draft", "active", "disabled"] as const;
export type SsoConnectionStatus = (typeof SSO_CONNECTION_STATUSES)[number];

export const SSO_PURPOSES = ["login", "test", "reauth", "link"] as const;
export type SsoPurpose = (typeof SSO_PURPOSES)[number];

export const ssoConnections = pgTable(
  "sso_connections",
  {
    id: text("id").primaryKey(),
    vendorId: vendorRef(),
    protocol: text("protocol", { enum: SSO_PROTOCOLS }).notNull(),
    name: text("name").notNull(),
    status: text("status", { enum: SSO_CONNECTION_STATUSES }).notNull().default("draft"),
    config: jsonb("config").$type<Record<string, unknown>>().notNull(),
    secretsEnc: encrypted("secrets_enc"),
    jitProvisioning: boolean("jit_provisioning").notNull().default(true),
    lastTestPassedAt: tstz("last_test_passed_at"),
    identityChangedAt: tstz("identity_changed_at"),
    firstActivatedAt: tstz("first_activated_at"),
    createdAt: createdAt(),
  },
  (t) => [
    tenantKey(t, t.vendorId),
    tenantFk([t.vendorId], [vendors.id]),
    isOneOf(t.protocol, SSO_PROTOCOLS),
    isOneOf(t.status, SSO_CONNECTION_STATUSES),
    encryptedCheck(t.secretsEnc),
  ],
);

export const ssoConnectionDomains = pgTable(
  "sso_connection_domains",
  {
    vendorId: vendorRef(),
    ssoConnectionId: text("sso_connection_id").notNull(),
    domainId: text("domain_id").notNull(),
  },
  (t) => [
    primaryKey({ name: "sso_connection_domains_pk", columns: [t.ssoConnectionId, t.domainId] }),
    uniqueIndex("sso_connection_domains_domain").on(t.domainId),
    tenantFk([t.vendorId], [vendors.id]),
    tenantFk([t.vendorId, t.ssoConnectionId], [ssoConnections.vendorId, ssoConnections.id]).onDelete("cascade"),
    tenantFk([t.vendorId, t.domainId], [domains.vendorId, domains.id]).onDelete("cascade"),
  ],
);

export const ssoIdentities = pgTable(
  "sso_identities",
  {
    vendorId: vendorRef(),
    ssoConnectionId: text("sso_connection_id").notNull(),
    subject: text("subject").notNull(),
    userId: text("user_id").notNull(),
    createdByConnection: boolean("created_by_connection").notNull(),
    lastLoginAt: tstz("last_login_at"),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ name: "sso_identities_pk", columns: [t.ssoConnectionId, t.subject] }),
    uniqueIndex("sso_identities_connection_user").on(t.ssoConnectionId, t.userId),
    index("sso_identities_user").on(t.userId),
    tenantFk([t.vendorId], [vendors.id]),
    tenantFk([t.vendorId, t.ssoConnectionId], [ssoConnections.vendorId, ssoConnections.id]).onDelete("cascade"),
    tenantFk([t.vendorId, t.userId], [memberships.vendorId, memberships.userId]).onDelete("cascade"),
  ],
);

export const ssoAuthRequests = pgTable(
  "sso_auth_requests",
  {
    id: text("id").primaryKey(),
    vendorId: vendorRef(),
    ssoConnectionId: text("sso_connection_id").notNull(),
    purpose: text("purpose", { enum: SSO_PURPOSES }).notNull(),
    sessionId: text("session_id"),
    linkUserId: text("link_user_id").references(() => users.id, { onDelete: "cascade" }),
    linkSubject: text("link_subject"),
    browserBindingHash: sha256Hex("browser_binding_hash").notNull(),
    oidcState: text("oidc_state"),
    oidcNonce: text("oidc_nonce"),
    oidcCodeVerifier: text("oidc_code_verifier"),
    samlRequestId: text("saml_request_id"),
    resultSubject: text("result_subject"),
    resultEmail: text("result_email"),
    resultName: text("result_name"),
    resultIdpMfa: boolean("result_idp_mfa"),
    resultEmailVerified: boolean("result_email_verified"),
    resultClaims: jsonb("result_claims").$type<Record<string, unknown>>(),
    resultError: text("result_error"),
    returnPath: text("return_path").notNull(),
    createdAt: createdAt(),
    expiresAt: tstz("expires_at").notNull(),
  },
  (t) => [
    tenantKey(t, t.vendorId),
    index("sso_auth_requests_expires_at").on(t.expiresAt),
    tenantFk([t.vendorId], [vendors.id]),
    tenantFk([t.vendorId, t.ssoConnectionId], [ssoConnections.vendorId, ssoConnections.id]).onDelete("cascade"),
    isOneOf(t.purpose, SSO_PURPOSES),
    sha256HexCheck(t.browserBindingHash),
    check("sso_auth_requests_relative_return_path", sql`${t.returnPath} like '/%' and ${t.returnPath} not like '//%'`),
    check(
      "sso_auth_requests_link_user",
      sql`(${t.purpose} = 'link') = (${t.linkUserId} is not null and ${t.linkSubject} is not null)`,
    ),
    check("sso_auth_requests_reauth_session", sql`${t.purpose} <> 'reauth' or ${t.sessionId} is not null`),
    expiresAfterCreation(t.expiresAt, t.createdAt),
  ],
);
