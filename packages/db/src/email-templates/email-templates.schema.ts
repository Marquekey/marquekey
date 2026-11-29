import { sql } from "drizzle-orm";
import { check, integer, pgTable, text, unique } from "drizzle-orm/pg-core";
import { encrypted, encryptedCheck, isOneOf, matches, tenantFk, tenantKey, updatedAt, vendorRef } from "../columns.ts";
import { products } from "../products/products.schema.ts";
import { LOCALE_PATTERN } from "../users/users.schema.ts";
import { vendors } from "../vendors/vendors.schema.ts";

export const EMAIL_TEMPLATE_KEY_PATTERN = "^[a-z][a-z0-9_]*$";

export const emailTemplates = pgTable(
  "email_templates",
  {
    id: text("id").primaryKey(),
    vendorId: vendorRef(),
    productId: text("product_id"),
    key: text("key").notNull(),
    locale: text("locale").notNull(),
    subject: text("subject").notNull(),
    bodyMd: text("body_md").notNull(),
    updatedBy: text("updated_by").notNull(),
    updatedAt: updatedAt(),
  },
  (t) => [
    tenantKey(t, t.vendorId, t.productId),
    tenantFk([t.vendorId], [vendors.id]),
    tenantFk([t.vendorId, t.productId], [products.vendorId, products.id]),
    unique("email_templates_scope_key_locale").on(t.vendorId, t.productId, t.key, t.locale).nullsNotDistinct(),
    matches(t.key, EMAIL_TEMPLATE_KEY_PATTERN),
    matches(t.locale, LOCALE_PATTERN),
  ],
);

export const EMAIL_SMTP_SECURITIES = ["tls", "starttls", "none"] as const;
export type EmailSmtpSecurity = (typeof EMAIL_SMTP_SECURITIES)[number];

export const emailSenders = pgTable(
  "email_senders",
  {
    vendorId: vendorRef().primaryKey(),
    fromAddress: text("from_address").notNull(),
    fromName: text("from_name"),
    host: text("host"),
    port: integer("port"),
    security: text("security", { enum: EMAIL_SMTP_SECURITIES }),
    username: text("username"),
    passwordEnc: encrypted("password_enc"),
    dkimSelector: text("dkim_selector"),
    updatedBy: text("updated_by").notNull(),
    updatedAt: updatedAt(),
  },
  (t) => [
    tenantFk([t.vendorId], [vendors.id]),
    isOneOf(t.security, EMAIL_SMTP_SECURITIES),
    encryptedCheck(t.passwordEnc),
    check(
      "email_senders_smtp_shape",
      sql`(${t.host} is null) = (${t.port} is null) and (${t.host} is null) = (${t.security} is null)`,
    ),
    check("email_senders_credential_shape", sql`${t.username} is not null or ${t.passwordEnc} is null`),
  ],
);
