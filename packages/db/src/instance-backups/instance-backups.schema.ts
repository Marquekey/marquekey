import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  unique,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { createdAt, encrypted, encryptedCheck, isOneOf, tstz } from "../columns.ts";
import { storageDestinations } from "../storage-destinations/storage-destinations.schema.ts";
import { users } from "../users/users.schema.ts";

export const RECOVERY_KEY_STATUSES = ["active", "retired"] as const;
export type RecoveryKeyStatus = (typeof RECOVERY_KEY_STATUSES)[number];

export const INSTANCE_BACKUP_TRIGGERS = ["schedule", "manual", "catch_up"] as const;
export type InstanceBackupTrigger = (typeof INSTANCE_BACKUP_TRIGGERS)[number];

export const INSTANCE_BACKUP_STATUSES = ["queued", "running", "ok", "failed", "canceled", "expired"] as const;
export type InstanceBackupStatus = (typeof INSTANCE_BACKUP_STATUSES)[number];

export const INSTANCE_BACKUP_WARNINGS = ["no_external_destination"] as const;
export type InstanceBackupWarning = (typeof INSTANCE_BACKUP_WARNINGS)[number];

export const INSTANCE_BACKUP_VERIFICATIONS = ["not_run", "passed", "failed", "skipped_disk"] as const;
export type InstanceBackupVerification = (typeof INSTANCE_BACKUP_VERIFICATIONS)[number];

export const INSTANCE_BACKUP_COPY_STATUSES = ["pending", "running", "ok", "failed", "canceled", "deleted"] as const;
export type InstanceBackupCopyStatus = (typeof INSTANCE_BACKUP_COPY_STATUSES)[number];

export const AGE_RECIPIENT_PATTERN = "^age1pq1[02-9ac-hj-np-z]+$";
export const AGE_RECIPIENT_LENGTH = 1959;

export const instanceRecoveryKeys = pgTable(
  "instance_recovery_keys",
  {
    id: text("id").primaryKey(),
    recipient: text("recipient").notNull(),
    status: text("status", { enum: RECOVERY_KEY_STATUSES }).notNull(),
    manifestKeyEnc: encrypted("manifest_key_enc").notNull(),
    createdBy: text("created_by").references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("instance_recovery_keys_one_active").on(sql`(true)`).where(sql`${t.status} = 'active'`),
    unique("instance_recovery_keys_recipient_key").on(t.recipient),
    isOneOf(t.status, RECOVERY_KEY_STATUSES),
    check(
      "instance_recovery_keys_recipient_format",
      sql`${t.recipient} ~ ${sql.raw(`'${AGE_RECIPIENT_PATTERN}'`)} and char_length(${t.recipient}) = ${sql.raw(String(AGE_RECIPIENT_LENGTH))}`,
    ),
    encryptedCheck(t.manifestKeyEnc),
  ],
);

export const instanceBackups = pgTable(
  "instance_backups",
  {
    id: text("id").primaryKey(),
    trigger: text("trigger", { enum: INSTANCE_BACKUP_TRIGGERS }).notNull(),
    status: text("status", { enum: INSTANCE_BACKUP_STATUSES }).notNull(),
    warning: text("warning", { enum: INSTANCE_BACKUP_WARNINGS }),
    instanceRecoveryKeyId: text("instance_recovery_key_id")
      .notNull()
      .references(() => instanceRecoveryKeys.id),
    epoch: text("epoch").notNull(),
    version: text("version").notNull(),
    postgresBytes: bigint("postgres_bytes", { mode: "number" }),
    sizeBytes: bigint("size_bytes", { mode: "number" }),
    manifestSha256: text("manifest_sha256"),
    hasLocalCopy: boolean("has_local_copy").notNull().default(false),
    verification: text("verification", { enum: INSTANCE_BACKUP_VERIFICATIONS }).notNull().default("not_run"),
    verificationMessage: text("verification_message"),
    deleteAfter: tstz("delete_after"),
    failureCode: text("failure_code"),
    failureMessage: text("failure_message"),
    requestedBy: text("requested_by").references(() => users.id),
    queuedAt: tstz("queued_at").notNull(),
    startedAt: tstz("started_at"),
    finishedAt: tstz("finished_at"),
  },
  (t) => [
    uniqueIndex("instance_backups_one_active").on(sql`(true)`).where(sql`${t.status} in ('queued', 'running')`),
    index("instance_backups_queued_at").on(t.queuedAt),
    check(
      "instance_backups_ok_shape",
      sql`${t.status} <> 'ok' or (${t.sizeBytes} is not null and ${t.manifestSha256} is not null)`,
    ),
    isOneOf(t.trigger, INSTANCE_BACKUP_TRIGGERS),
    isOneOf(t.status, INSTANCE_BACKUP_STATUSES),
    isOneOf(t.warning, INSTANCE_BACKUP_WARNINGS),
    isOneOf(t.verification, INSTANCE_BACKUP_VERIFICATIONS),
  ],
);

export const instanceBackupCopies = pgTable(
  "instance_backup_copies",
  {
    instanceBackupId: text("instance_backup_id")
      .notNull()
      .references(() => instanceBackups.id, { onDelete: "cascade" }),
    storageDestinationId: text("storage_destination_id")
      .notNull()
      .references(() => storageDestinations.id),
    prefix: text("prefix").notNull(),
    status: text("status", { enum: INSTANCE_BACKUP_COPY_STATUSES }).notNull(),
    attempts: integer("attempts").notNull().default(0),
    nextAttemptAt: tstz("next_attempt_at"),
    heartbeatAt: tstz("heartbeat_at"),
    checkedAt: tstz("checked_at"),
    failureCode: text("failure_code"),
    failureMessage: text("failure_message"),
    finishedAt: tstz("finished_at"),
  },
  (t) => [
    primaryKey({ name: "instance_backup_copies_pk", columns: [t.instanceBackupId, t.storageDestinationId] }),
    index("instance_backup_copies_storage_destination_id").on(t.storageDestinationId),
    isOneOf(t.status, INSTANCE_BACKUP_COPY_STATUSES),
  ],
);

export const instanceBackupDestinations = pgTable(
  "instance_backup_destinations",
  {
    storageDestinationId: text("storage_destination_id")
      .primaryKey()
      .references(() => storageDestinations.id),
    position: integer("position").notNull(),
  },
  (t) => [
    unique("instance_backup_destinations_position").on(t.position),
    check("instance_backup_destinations_position_positive", sql`${t.position} >= 0`),
  ],
);

export const instanceRestores = pgTable(
  "instance_restores",
  {
    id: text("id").primaryKey(),
    backupId: text("backup_id").notNull(),
    backupCreatedAt: tstz("backup_created_at").notNull(),
    restoredAt: tstz("restored_at").notNull(),
    announcedAt: tstz("announced_at"),
    trustReviewedAt: tstz("trust_reviewed_at"),
    trustReviewedBy: text("trust_reviewed_by").references(() => users.id),
  },
  (t) => [
    uniqueIndex("instance_restores_one_pending_review").on(sql`(true)`).where(sql`${t.trustReviewedAt} is null`),
    check("instance_restores_reviewed_shape", sql`(${t.trustReviewedAt} is null) = (${t.trustReviewedBy} is null)`),
    check("instance_restores_backup_before_restore", sql`${t.backupCreatedAt} <= ${t.restoredAt}`),
  ],
);
