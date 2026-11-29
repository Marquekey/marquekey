import { sql } from "drizzle-orm";
import { check, index, integer, pgTable, primaryKey, text, uniqueIndex } from "drizzle-orm/pg-core";
import { createdAt, encrypted, encryptedCheck, isOneOf, matches, tenantFk, tenantKey, tstz } from "../columns.ts";
import { vendors } from "../vendors/vendors.schema.ts";

export const CERTIFICATE_KINDS = ["store", "portal", "src", "platform_wildcard"] as const;
export type CertificateKind = (typeof CERTIFICATE_KINDS)[number];

export const CERTIFICATE_STATUSES = ["pending", "active", "failed", "revoked"] as const;
export type CertificateStatus = (typeof CERTIFICATE_STATUSES)[number];

export const WILDCARD_HOSTNAME_PATTERN = "^(\\*\\.)?([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\\.)+[a-z]{2,63}$";

export const domainCertificates = pgTable(
  "domain_certificates",
  {
    id: text("id").primaryKey(),
    vendorId: text("vendor_id"),
    host: text("host").notNull(),
    kind: text("kind", { enum: CERTIFICATE_KINDS }).notNull(),
    status: text("status", { enum: CERTIFICATE_STATUSES }).notNull(),
    issuerCa: text("issuer_ca"),
    notAfter: tstz("not_after"),
    certPem: text("cert_pem"),
    keyEnc: encrypted("key_enc"),
    attempts: integer("attempts").notNull().default(0),
    renewAfter: tstz("renew_after"),
    lastError: text("last_error"),
    retryAfter: tstz("retry_after"),
    createdAt: createdAt(),
  },
  (t) => [
    tenantKey(t, t.vendorId),
    tenantFk([t.vendorId], [vendors.id]),
    isOneOf(t.kind, CERTIFICATE_KINDS),
    isOneOf(t.status, CERTIFICATE_STATUSES),
    matches(t.host, WILDCARD_HOSTNAME_PATTERN),
    encryptedCheck(t.keyEnc),
    check("domain_certificates_vendor", sql`(${t.vendorId} is null) = (${t.kind} = 'platform_wildcard')`),
    check(
      "domain_certificates_active_shape",
      sql`${t.status} <> 'active' or (${t.certPem} is not null and ${t.keyEnc} is not null and ${t.notAfter} is not null)`,
    ),
    uniqueIndex("domain_certificates_live_host").on(t.host).where(sql`${t.status} in ('pending', 'active')`),
    check("domain_certificates_attempts", sql`${t.attempts} >= 0`),
    index("domain_certificates_status_retry").on(t.status, t.retryAfter),
  ],
);

export const acmeIssuances = pgTable(
  "acme_issuances",
  {
    registeredDomain: text("registered_domain").notNull(),
    host: text("host").notNull(),
    directoryUrl: text("directory_url").notNull(),
    at: tstz("at").notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ name: "acme_issuances_pk", columns: [t.registeredDomain, t.host, t.at] }),
    index("acme_issuances_domain_at").on(t.registeredDomain, t.at),
    matches(t.host, WILDCARD_HOSTNAME_PATTERN),
  ],
);
