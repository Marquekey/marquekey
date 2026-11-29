import { sql } from "drizzle-orm";
import { boolean, check, integer, jsonb, pgTable, text, uniqueIndex } from "drizzle-orm/pg-core";
import { createdAt, encrypted, encryptedCheck, isOneOf, tstz, updatedAt } from "../columns.ts";

export const STORAGE_PROVIDERS = ["s3", "azureblob", "gcs", "b2", "sftp", "ftp", "webdav", "rclone"] as const;
export type StorageProvider = (typeof STORAGE_PROVIDERS)[number];

export const STORAGE_TEST_KINDS = ["delivery", "connectivity", "host_key"] as const;
export type StorageTestKind = (typeof STORAGE_TEST_KINDS)[number];

export const STORAGE_TEST_STEPS = ["connect", "write", "list", "read", "delete"] as const;
export type StorageTestStep = (typeof STORAGE_TEST_STEPS)[number];

export const storageDestinations = pgTable(
  "storage_destinations",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull().unique("storage_destinations_name_key"),
    provider: text("provider", { enum: STORAGE_PROVIDERS }).notNull(),
    config: jsonb("config").$type<Record<string, unknown>>().notNull(),
    secretsEnc: encrypted("secrets_enc"),
    version: integer("version").notNull().default(1),
    isDefault: boolean("is_default").notNull().default(false),
    lastTestAt: tstz("last_test_at"),
    lastTestKind: text("last_test_kind", { enum: STORAGE_TEST_KINDS }),
    lastTestOk: boolean("last_test_ok"),
    lastTestVersion: integer("last_test_version"),
    lastTestFailedStep: text("last_test_failed_step", { enum: STORAGE_TEST_STEPS }),
    lastTestMessage: text("last_test_message"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("storage_destinations_one_default").on(t.isDefault).where(sql`${t.isDefault}`),
    isOneOf(t.provider, STORAGE_PROVIDERS),
    isOneOf(t.lastTestKind, STORAGE_TEST_KINDS),
    isOneOf(t.lastTestFailedStep, STORAGE_TEST_STEPS),
    encryptedCheck(t.secretsEnc),
    check("storage_destinations_positive_version", sql`${t.version} >= 1`),
    check(
      "storage_destinations_last_test_complete",
      sql`num_nonnulls(${t.lastTestAt}, ${t.lastTestKind}, ${t.lastTestOk}, ${t.lastTestVersion}) in (0, 4)`,
    ),
  ],
);
