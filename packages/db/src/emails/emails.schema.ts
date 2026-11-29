import { sql } from "drizzle-orm";
import { boolean, check, index, integer, pgTable, text } from "drizzle-orm/pg-core";
import { bothOrNeither, createdAt, encrypted, encryptedCheck, isOneOf, modeCheck, tenantFk, tstz } from "../columns.ts";
import { vendors } from "../vendors/vendors.schema.ts";

export const EMAIL_STATUSES = ["pending", "held_quota", "sent", "failed", "suppressed_test"] as const;
export type EmailStatus = (typeof EMAIL_STATUSES)[number];

export const emailOutbox = pgTable(
  "email_outbox",
  {
    id: text("id").primaryKey(),
    vendorId: text("vendor_id"),
    mode: text("mode"),
    payloadEnc: encrypted("payload_enc").notNull(),
    status: text("status", { enum: EMAIL_STATUSES }).notNull().default("pending"),
    attempts: integer("attempts").notNull().default(0),
    nextAttemptAt: tstz("next_attempt_at").notNull(),
    lastError: text("last_error"),
    countsTowardQuota: boolean("counts_toward_quota").notNull().default(true),
    createdAt: createdAt(),
    sentAt: tstz("sent_at"),
  },
  (t) => [
    tenantFk([t.vendorId], [vendors.id]),
    modeCheck(t.mode),
    encryptedCheck(t.payloadEnc),
    isOneOf(t.status, EMAIL_STATUSES),
    bothOrNeither(t.vendorId, t.mode),
    check("email_outbox_sent_shape", sql`(${t.status} = 'sent') = (${t.sentAt} is not null)`),
    index("email_outbox_pending").on(t.nextAttemptAt).where(sql`${t.status} = 'pending'`),
    index("email_outbox_held_quota").on(t.vendorId, t.createdAt).where(sql`${t.status} = 'held_quota'`),
  ],
);
