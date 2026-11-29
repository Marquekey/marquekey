import { pgTable, text, uniqueIndex } from "drizzle-orm/pg-core";
import { createdAt, encrypted, encryptedCheck, isOneOf, tenantFk, tenantKey, vendorRef } from "../../columns.ts";
import { vendors } from "../../vendors/vendors.schema.ts";

export const KMS_PROVIDERS = ["gcp_kms", "vault_transit", "pkcs11", "aws_kms"] as const;
export type KmsProvider = (typeof KMS_PROVIDERS)[number];

export const KMS_KEY_PURPOSES = ["issuer", "distribution", "root"] as const;
export type KmsKeyPurpose = (typeof KMS_KEY_PURPOSES)[number];

export const KMS_KEY_STATUSES = ["active", "failing", "retired"] as const;
export type KmsKeyStatus = (typeof KMS_KEY_STATUSES)[number];

export const kmsKeys = pgTable(
  "kms_keys",
  {
    id: text("id").primaryKey(),
    vendorId: vendorRef(),
    provider: text("provider", { enum: KMS_PROVIDERS }).notNull(),
    keyRef: text("key_ref").notNull(),
    publicKey: text("public_key").notNull(),
    purpose: text("purpose", { enum: KMS_KEY_PURPOSES }).notNull(),
    credentialsEnc: encrypted("credentials_enc").notNull(),
    status: text("status", { enum: KMS_KEY_STATUSES }).notNull().default("active"),
    createdAt: createdAt(),
  },
  (t) => [
    tenantKey(t, t.vendorId),
    tenantFk([t.vendorId], [vendors.id]),
    isOneOf(t.provider, KMS_PROVIDERS),
    isOneOf(t.purpose, KMS_KEY_PURPOSES),
    isOneOf(t.status, KMS_KEY_STATUSES),
    encryptedCheck(t.credentialsEnc),
    uniqueIndex("kms_keys_vendor_public_key").on(t.vendorId, t.publicKey),
  ],
);
