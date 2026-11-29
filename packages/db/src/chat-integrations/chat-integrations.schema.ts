import { sql } from "drizzle-orm";
import { boolean, check, index, integer, pgTable, text, unique, uniqueIndex } from "drizzle-orm/pg-core";
import {
  createdAt,
  encrypted,
  encryptedCheck,
  isOneOf,
  modeCheck,
  modeColumn,
  tenantFk,
  tenantKey,
  tstz,
  updatedAt,
  vendorRef,
} from "../columns.ts";
import { notificationEvents } from "../notifications/notifications.schema.ts";
import { vendors } from "../vendors/vendors.schema.ts";

export const CHAT_PROVIDERS = ["slack", "discord", "teams"] as const;
export type ChatProvider = (typeof CHAT_PROVIDERS)[number];

export const CHAT_BROKEN_CODES = ["webhook_not_found", "address_not_allowed"] as const;
export type ChatBrokenCode = (typeof CHAT_BROKEN_CODES)[number];

export const CHAT_MESSAGE_STATUSES = ["pending", "sent", "dead"] as const;
export type ChatMessageStatus = (typeof CHAT_MESSAGE_STATUSES)[number];

export const chatIntegrations = pgTable(
  "chat_integrations",
  {
    id: text("id").primaryKey(),
    vendorId: vendorRef(),
    mode: modeColumn(),
    provider: text("provider", { enum: CHAT_PROVIDERS }).notNull(),
    name: text("name").notNull(),
    isEnabled: boolean("is_enabled").notNull().default(true),
    urlEnc: encrypted("url_enc").notNull(),
    urlHost: text("url_host").notNull(),
    eventTypes: text("event_types").array().notNull().default(sql`'{}'::text[]`),
    errorCode: text("error_code", { enum: CHAT_BROKEN_CODES }),
    errorAt: tstz("error_at"),
    lastSentAt: tstz("last_sent_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    tenantKey(t, t.vendorId, t.mode),
    unique("chat_integrations_vendor_id_id").on(t.vendorId, t.id),
    modeCheck(t.mode),
    tenantFk([t.vendorId], [vendors.id]),
    isOneOf(t.provider, CHAT_PROVIDERS),
    encryptedCheck(t.urlEnc),
    check("chat_integrations_name_length", sql`char_length(${t.name}) between 1 and 80`),
    check("chat_integrations_error_shape", sql`(${t.errorCode} is null) = (${t.errorAt} is null)`),
    uniqueIndex("chat_integrations_vendor_id_mode_name").on(t.vendorId, t.mode, t.name),
  ],
);

export const chatMessages = pgTable(
  "chat_messages",
  {
    id: text("id").primaryKey(),
    vendorId: vendorRef(),
    chatIntegrationId: text("chat_integration_id").notNull(),
    notificationEventId: text("notification_event_id").notNull(),
    status: text("status", { enum: CHAT_MESSAGE_STATUSES }).notNull().default("pending"),
    attempts: integer("attempts").notNull().default(0),
    nextAttemptAt: tstz("next_attempt_at").notNull(),
    lockedUntil: tstz("locked_until"),
    lastError: text("last_error"),
    sentAt: tstz("sent_at"),
    createdAt: createdAt(),
  },
  (t) => [
    tenantKey(t, t.vendorId),
    tenantFk([t.vendorId], [vendors.id]),
    tenantFk([t.vendorId, t.chatIntegrationId], [chatIntegrations.vendorId, chatIntegrations.id]).onDelete("cascade"),
    tenantFk([t.vendorId, t.notificationEventId], [notificationEvents.vendorId, notificationEvents.id]).onDelete(
      "cascade",
    ),
    isOneOf(t.status, CHAT_MESSAGE_STATUSES),
    check("chat_messages_sent_shape", sql`(${t.status} = 'sent') = (${t.sentAt} is not null)`),
    uniqueIndex("chat_messages_chat_integration_id_event_id").on(t.chatIntegrationId, t.notificationEventId),
    index("chat_messages_pending").on(t.nextAttemptAt).where(sql`${t.status} = 'pending'`),
    index("chat_messages_created").on(t.vendorId, t.createdAt),
  ],
);
