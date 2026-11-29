import { sql } from "drizzle-orm";
import { check, index, integer, jsonb, pgTable, text } from "drizzle-orm/pg-core";
import { createdAt, encrypted, encryptedCheck, isOneOf, tenantFk, tenantKey, tstz, vendorRef } from "../../columns.ts";
import { vendors } from "../../vendors/vendors.schema.ts";

export const SIEM_PROVIDERS = ["http", "splunk", "datadog", "elasticsearch", "loki", "betterstack"] as const;
export type SiemProvider = (typeof SIEM_PROVIDERS)[number];

export const SIEM_DESTINATION_STATUSES = ["active", "paused", "failing"] as const;
export type SiemDestinationStatus = (typeof SIEM_DESTINATION_STATUSES)[number];

export const siemDestinations = pgTable(
  "siem_destinations",
  {
    id: text("id").primaryKey(),
    vendorId: vendorRef(),
    name: text("name").notNull(),
    provider: text("provider", { enum: SIEM_PROVIDERS }).notNull(),
    config: jsonb("config").$type<Record<string, unknown>>().notNull(),
    secretEnc: encrypted("secret_enc").notNull(),
    eventFilter: text("event_filter").array().notNull().default(sql`'{}'::text[]`),
    productIds: text("product_ids").array(),
    cursorAt: tstz("cursor_at"),
    cursorEventId: text("cursor_event_id"),
    status: text("status", { enum: SIEM_DESTINATION_STATUSES }).notNull().default("active"),
    lastError: text("last_error"),
    lastDeliveredAt: tstz("last_delivered_at"),
    failingSince: tstz("failing_since"),
    attempts: integer("attempts").notNull().default(0),
    nextAttemptAt: tstz("next_attempt_at"),
    lockedUntil: tstz("locked_until"),
    createdAt: createdAt(),
  },
  (t) => [
    tenantKey(t, t.vendorId),
    tenantFk([t.vendorId], [vendors.id]),
    isOneOf(t.provider, SIEM_PROVIDERS),
    isOneOf(t.status, SIEM_DESTINATION_STATUSES),
    encryptedCheck(t.secretEnc),
    index("siem_destinations_due").on(t.status, t.nextAttemptAt),
    check("siem_destinations_attempts", sql`${t.attempts} >= 0`),
    check("siem_destinations_cursor", sql`(${t.cursorAt} is null) = (${t.cursorEventId} is null)`),
  ],
);
