import { NOTICE_SEVERITIES, type NoticeSeverity } from "@marquekey/platform/entries";
import { getTableName, sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  boolean,
  check,
  index,
  integer,
  jsonb,
  type PgTableExtraConfigValue,
  pgTable,
  primaryKey,
  text,
  unique,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import {
  createdAt,
  isOneOf,
  modeCheck,
  resellerRef,
  resellerScope,
  tenantFk,
  tenantKey,
  tstz,
  updatedAt,
  vendorRef,
} from "../columns.ts";
import { resellerMembers } from "../enterprise/resellers/resellers.schema.ts";
import { memberships } from "../members/members.schema.ts";
import { resellers } from "../resellers/resellers.schema.ts";
import { vendors } from "../vendors/vendors.schema.ts";

export const SEVERITIES = NOTICE_SEVERITIES;
export type Severity = NoticeSeverity;

export const DELIVERY_STATUSES = ["pending", "sent", "skipped"] as const;
export type DeliveryStatus = (typeof DELIVERY_STATUSES)[number];

function vendorMember() {
  return text("vendor_member").generatedAlwaysAs(sql`case when "reseller_id" is null then "user_id" end`);
}

function recipientKeys(columns: {
  vendorId: AnyPgColumn;
  userId: AnyPgColumn;
  resellerId: AnyPgColumn;
  vendorMember: AnyPgColumn;
}): PgTableExtraConfigValue[] {
  const { vendorId, userId, resellerId, vendorMember: member } = columns;
  return [
    tenantFk([vendorId, member], [memberships.vendorId, memberships.userId]).onDelete("cascade"),
    tenantFk([vendorId, resellerId], [resellers.vendorId, resellers.id]),
    tenantFk(
      [vendorId, resellerId, userId],
      [resellerMembers.vendorId, resellerMembers.resellerId, resellerMembers.userId],
    ).onDelete("cascade"),
    check(`${getTableName(userId.table)}_one_recipient`, sql`(${resellerId} is null) = (${member} is not null)`),
  ];
}

export const notificationEvents = pgTable(
  "notification_events",
  {
    id: text("id").primaryKey(),
    vendorId: vendorRef(),
    mode: text("mode"),
    resellerId: resellerRef(),
    type: text("type").notNull(),
    severity: text("severity", { enum: SEVERITIES }).notNull(),
    subjectType: text("subject_type").notNull(),
    subjectRef: text("subject_ref").notNull(),
    subjectName: text("subject_name").notNull(),
    groupKey: text("group_key"),
    dedupeKey: text("dedupe_key").notNull(),
    data: jsonb("data").$type<Record<string, unknown>>().notNull(),
    occurredAt: tstz("occurred_at").notNull(),
    fannedOutAt: tstz("fanned_out_at"),
    fanoutAttempts: integer("fanout_attempts").notNull().default(0),
  },
  (t) => [
    tenantKey(t, t.vendorId, t.mode),
    unique("notification_events_vendor_id_id").on(t.vendorId, t.id),
    tenantFk([t.vendorId], [vendors.id]),
    modeCheck(t.mode),
    isOneOf(t.severity, SEVERITIES),
    uniqueIndex("notification_events_vendor_id_dedupe_key").on(t.vendorId, t.dedupeKey),
    index("notification_events_pending_fanout").on(t.occurredAt).where(sql`${t.fannedOutAt} is null`),
  ],
);

export const notifications = pgTable(
  "notifications",
  {
    id: text("id").primaryKey(),
    vendorId: vendorRef(),
    userId: text("user_id").notNull(),
    resellerId: resellerRef(),
    vendorMember: vendorMember(),
    notificationEventId: text("notification_event_id").notNull(),
    readAt: tstz("read_at"),
    resolvedAt: tstz("resolved_at"),
    createdAt: createdAt(),
  },
  (t): PgTableExtraConfigValue[] => [
    tenantKey(t, t.vendorId),
    tenantFk([t.vendorId], [vendors.id]),
    ...recipientKeys(t),
    tenantFk([t.vendorId, t.notificationEventId], [notificationEvents.vendorId, notificationEvents.id]).onDelete(
      "cascade",
    ),
    uniqueIndex("notifications_user_id_event_id").on(t.userId, t.notificationEventId),
    index("notifications_user_id_created_at").on(t.userId, t.createdAt),
    index("notifications_unread_by_user").on(t.userId).where(sql`${t.readAt} is null`),
  ],
);

export const notificationDeliveries = pgTable(
  "notification_deliveries",
  {
    id: text("id").primaryKey(),
    vendorId: vendorRef(),
    notificationEventId: text("notification_event_id").notNull(),
    userId: text("user_id").notNull(),
    resellerId: resellerRef(),
    vendorMember: vendorMember(),
    status: text("status", { enum: DELIVERY_STATUSES }).notNull(),
    sendAfter: tstz("send_after").notNull(),
    skipReason: text("skip_reason"),
    sentAt: tstz("sent_at"),
    createdAt: createdAt(),
  },
  (t): PgTableExtraConfigValue[] => [
    tenantKey(t, t.vendorId),
    tenantFk([t.vendorId], [vendors.id]),
    ...recipientKeys(t),
    tenantFk([t.vendorId, t.notificationEventId], [notificationEvents.vendorId, notificationEvents.id]).onDelete(
      "cascade",
    ),
    uniqueIndex("notification_deliveries_event_id_user_id").on(t.notificationEventId, t.userId),
    index("notification_deliveries_pending_by_user").on(t.userId, t.sendAfter).where(sql`${t.status} = 'pending'`),
    isOneOf(t.status, DELIVERY_STATUSES),
    check("notification_deliveries_sent_shape", sql`(${t.status} = 'sent') = (${t.sentAt} is not null)`),
  ],
);

export const notificationPreferences = pgTable(
  "notification_preferences",
  {
    userId: text("user_id").notNull(),
    vendorId: vendorRef(),
    resellerId: resellerRef(),
    resellerScope: resellerScope(),
    vendorMember: vendorMember(),
    eventType: text("event_type").notNull(),
    inApp: boolean("in_app").notNull(),
    email: boolean("email").notNull(),
    updatedAt: updatedAt(),
  },
  (t): PgTableExtraConfigValue[] => [
    primaryKey({ name: "notification_preferences_pk", columns: [t.userId, t.vendorId, t.resellerScope, t.eventType] }),
    tenantFk([t.vendorId], [vendors.id]),
    ...recipientKeys(t),
    index("notification_preferences_vendor_id_event_type").on(t.vendorId, t.eventType),
  ],
);
