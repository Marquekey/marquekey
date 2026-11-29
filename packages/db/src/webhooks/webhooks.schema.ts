import { sql } from "drizzle-orm";
import { boolean, check, index, integer, pgTable, text } from "drizzle-orm/pg-core";
import {
  bothOrNeither,
  createdAt,
  encrypted,
  encryptedCheck,
  isOneOf,
  modeCheck,
  modeColumn,
  resellerProductIdsCheck,
  resellerRef,
  tenantFk,
  tenantKey,
  tstz,
  updatedAt,
  vendorRef,
} from "../columns.ts";
import { devListenSessions } from "../dev-listen/dev-listen.schema.ts";
import { resellers } from "../resellers/resellers.schema.ts";
import { vendors } from "../vendors/vendors.schema.ts";

export const WEBHOOK_DELIVERY_STATUSES = ["pending", "delivered", "failed", "dead"] as const;
export const DELIVERY_STATUS = {
  pending: "pending",
  delivered: "delivered",
  failed: "failed",
  dead: "dead",
} as const satisfies Record<(typeof WEBHOOK_DELIVERY_STATUSES)[number], string>;
export type WebhookDeliveryStatus = (typeof WEBHOOK_DELIVERY_STATUSES)[number];

export const webhooks = pgTable(
  "webhooks",
  {
    id: text("id").primaryKey(),
    vendorId: vendorRef(),
    mode: modeColumn(),
    url: text("url").notNull(),
    secretEnc: encrypted("secret_enc").notNull(),
    previousSecretEnc: encrypted("previous_secret_enc"),
    previousSecretUntil: tstz("previous_secret_until"),
    events: text("events").array().notNull(),
    productIds: text("product_ids").array(),
    resellerId: resellerRef(),
    resellerProductId: text("reseller_product_id"),
    active: boolean("active").notNull().default(true),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    tenantKey(t, t.vendorId, t.mode),
    modeCheck(t.mode),
    tenantFk([t.vendorId], [vendors.id]),
    tenantFk(
      [t.vendorId, t.resellerProductId, t.mode, t.resellerId],
      [resellers.vendorId, resellers.productId, resellers.mode, resellers.id],
    ),
    bothOrNeither(t.resellerId, t.resellerProductId),
    resellerProductIdsCheck(t.resellerId, t.resellerProductId, t.productIds),
    encryptedCheck(t.secretEnc),
    encryptedCheck(t.previousSecretEnc),
    bothOrNeither(t.previousSecretEnc, t.previousSecretUntil),
    index("webhooks_active_vendor_mode").on(t.vendorId, t.mode).where(sql`${t.active}`),
  ],
);

export const webhookDeliveries = pgTable(
  "webhook_deliveries",
  {
    id: text("id").primaryKey(),
    vendorId: vendorRef(),
    mode: modeColumn(),
    webhookId: text("webhook_id"),
    listenSessionId: text("listen_session_id"),
    eventId: text("event_id").notNull(),
    eventAt: tstz("event_at").notNull(),
    status: text("status", { enum: WEBHOOK_DELIVERY_STATUSES }).notNull().default("pending"),
    attempts: integer("attempts").notNull().default(0),
    lastResponseCode: integer("last_response_code"),
    lastError: text("last_error"),
    nextAttemptAt: tstz("next_attempt_at"),
    lockedUntil: tstz("locked_until"),
    deliveredAt: tstz("delivered_at"),
    createdAt: createdAt(),
    retryWindowAt: tstz("retry_window_at").notNull().defaultNow(),
  },
  (t) => [
    tenantKey(t, t.vendorId, t.mode),
    modeCheck(t.mode),
    tenantFk([t.vendorId], [vendors.id]),
    tenantFk([t.vendorId, t.mode, t.webhookId], [webhooks.vendorId, webhooks.mode, webhooks.id]).onDelete("cascade"),
    tenantFk(
      [t.vendorId, t.mode, t.listenSessionId],
      [devListenSessions.vendorId, devListenSessions.mode, devListenSessions.id],
    ).onDelete("cascade"),
    check("webhook_deliveries_one_target", sql`(${t.webhookId} is null) <> (${t.listenSessionId} is null)`),
    isOneOf(t.status, WEBHOOK_DELIVERY_STATUSES),
    check("webhook_deliveries_delivered_shape", sql`(${t.status} = 'delivered') = (${t.deliveredAt} is not null)`),
    index("webhook_deliveries_pending").on(t.status, t.nextAttemptAt),
    index("webhook_deliveries_webhook").on(t.webhookId, t.createdAt.desc()),
    index("webhook_deliveries_created").on(t.vendorId, t.createdAt),
    index("webhook_deliveries_listen").on(t.listenSessionId, t.createdAt).where(sql`${t.listenSessionId} is not null`),
  ],
);
