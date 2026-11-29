import { drizzle } from "drizzle-orm/postgres-js";
import { notificationEvents, notifications } from "../notifications/notifications.schema.ts";
import { defineFactory, fixtureId } from "./fixtures.ts";

export type NotificationEventRow = typeof notificationEvents.$inferInsert;
export type NotificationRow = typeof notifications.$inferInsert;

const FIXTURE_AT = new Date("2026-01-01T00:00:00Z");

export const makeNotificationEvent = defineFactory<NotificationEventRow>({
  build: (ctx, overrides) => {
    const id = fixtureId(ctx.random, "nev_");
    return {
      id,
      vendorId: ctx.tenant.vendorId,
      mode: ctx.tenant.mode,
      type: "usage.limit_reached",
      severity: "warning",
      subjectType: "license",
      subjectRef: "lic_fixture",
      subjectName: "Fixture Customer",
      dedupeKey: `fixture:${id}`,
      data: { licenseId: "lic_fixture", limitKey: "seats", limitName: "Seats", limit: 3, observed: 4 },
      occurredAt: FIXTURE_AT,
      ...overrides,
    };
  },
  insert: async (ctx, row) => {
    await drizzle(ctx.sql).insert(notificationEvents).values(row);
  },
});

export const makeNotification = defineFactory<
  NotificationRow,
  { userId: string; event: NotificationEventRow } & Partial<NotificationRow>
>({
  build: (ctx, { userId, event, ...overrides }) => ({
    id: fixtureId(ctx.random, "ntf_"),
    vendorId: ctx.tenant.vendorId,
    userId,
    notificationEventId: event.id,
    createdAt: FIXTURE_AT,
    ...overrides,
  }),
  insert: async (ctx, row) => {
    await drizzle(ctx.sql).insert(notifications).values(row);
  },
});
