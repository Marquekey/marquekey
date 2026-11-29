import { sql } from "drizzle-orm";
import { check, integer, pgTable, text, uniqueIndex } from "drizzle-orm/pg-core";
import { createdAt, encrypted, encryptedCheck, isOneOf, updatedAt } from "../columns.ts";

export const INSTANCE_LICENSE_STATES = ["poc", "valid", "grace", "expired", "unlicensed"] as const;
export type InstanceLicenseState = (typeof INSTANCE_LICENSE_STATES)[number];

export const INSTANCE_ROW_ID = "instance";

export const instanceLicense = pgTable(
  "instance_license",
  {
    id: text("id").primaryKey().default(INSTANCE_ROW_ID),
    bundle: text("bundle"),
    state: text("state", { enum: INSTANCE_LICENSE_STATES }).notNull(),
    storageEnc: encrypted("storage_enc"),
    storageVersion: integer("storage_version").notNull().default(0),
    updatedAt: updatedAt(),
  },
  (t) => [
    check("instance_license_single_row", sql`${t.id} = ${sql.raw(`'${INSTANCE_ROW_ID}'`)}`),
    isOneOf(t.state, INSTANCE_LICENSE_STATES),
    encryptedCheck(t.storageEnc),
  ],
);

export const INSTANCE_KEK_STATUSES = ["active", "retiring", "lost", "destroyed"] as const;

export const instanceKek = pgTable(
  "instance_kek",
  {
    version: integer("version").primaryKey(),
    wrappedDek: encrypted("wrapped_dek").notNull(),
    status: text("status", { enum: INSTANCE_KEK_STATUSES }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    encryptedCheck(t.wrappedDek),
    isOneOf(t.status, INSTANCE_KEK_STATUSES),
    check("instance_kek_version_positive", sql`${t.version} >= 1`),
    uniqueIndex("instance_kek_one_active").on(t.status).where(sql`${t.status} = 'active'`),
  ],
);

export const instanceSecrets = pgTable(
  "instance_secrets",
  {
    name: text("name").primaryKey(),
    valueEnc: encrypted("value_enc").notNull(),
    updatedAt: updatedAt(),
  },
  (t) => [encryptedCheck(t.valueEnc)],
);
