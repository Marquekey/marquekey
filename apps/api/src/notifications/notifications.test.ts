import { expect, test } from "bun:test";
import { events } from "@marquekey/db/events";
import { notificationEvents, notifications } from "@marquekey/db/notifications";
import { and, eq } from "drizzle-orm";
import { useHarness } from "../infra/testing.ts";
import { fanOutPendingEvents } from "../notification-deliveries/notification-deliveries.fanout.ts";
import { cleanupNotificationHistory } from "./notifications.service.ts";
import { emit, vendorWith } from "./test/notifications.lab.ts";

const harness = useHarness("notifications");

interface Inbox {
  data: {
    id: string;
    type: string;
    title: string;
    text: string;
    mode: string | null;
    readAt: string | null;
    group: string;
  }[];
  nextCursor: string | null;
}

const ROLES = ["owner", "admin", "developer", "viewer"] as const;

test("a usage limit reaches owners and admins, is rendered for the reader and can be read", async () => {
  const { vendorId, as } = await vendorWith(harness, ROLES);
  expect(await emit(harness, vendorId, "usage.limit_reached")).not.toBeNull();
  await fanOutPendingEvents(harness.deps);
  const owner = (await harness.request(as("owner"), "GET", "/v1/notifications")).json as Inbox;
  expect(owner.data).toHaveLength(1);
  expect(owner.data[0]).toMatchObject({ type: "usage.limit_reached", group: "licensing", readAt: null });
  expect(owner.data[0]?.title).toContain("Globex");
  expect(((await harness.request(as("admin"), "GET", "/v1/notifications")).json as Inbox).data).toHaveLength(1);
  expect(((await harness.request(as("developer"), "GET", "/v1/notifications")).json as Inbox).data).toHaveLength(0);
  expect((await harness.request(as("owner"), "GET", "/v1/notifications/unread-count")).json).toEqual({ count: 1 });
  const id = owner.data[0]?.id ?? "";
  expect((await harness.request(as("owner"), "POST", `/v1/notifications/${id}/read`)).status).toBe(200);
  expect((await harness.request(as("owner"), "GET", "/v1/notifications/unread-count")).json).toEqual({ count: 0 });
  const unread = await harness.request(
    as("owner"),
    "GET",
    "/v1/notifications?unread=true&group=licensing&severity=warning",
  );
  expect((unread.json as Inbox).data).toHaveLength(0);
});

test("the inbox follows the language of the request", async () => {
  const { vendorId, as } = await vendorWith(harness, ROLES);
  await emit(harness, vendorId, "certificate.expiring", { severity: "warning" });
  await fanOutPendingEvents(harness.deps);
  const es = await harness.request(as("owner"), "GET", "/v1/notifications", undefined, {
    headers: { "accept-language": "es" },
  });
  expect((es.json as Inbox).data[0]?.text).toContain("9 de noviembre de 2026");
});

test("the dedupe key is per vendor and mode, and an invalid payload is refused", async () => {
  const { vendorId } = await vendorWith(harness, ROLES);
  expect(await emit(harness, vendorId, "webhook.delivery_failed", { dedupeKey: "same", mode: "test" })).not.toBeNull();
  expect(await emit(harness, vendorId, "webhook.delivery_failed", { dedupeKey: "same", mode: "test" })).toBeNull();
  expect(await emit(harness, vendorId, "webhook.delivery_failed", { dedupeKey: "same", mode: "live" })).not.toBeNull();
  expect(await emit(harness, vendorId, "webhook.delivery_failed", { dedupeKey: "same" })).not.toBeNull();
  await expect(
    harness.db.transaction((tx) =>
      import("./notifications.service.ts").then(({ emitNotice }) =>
        emitNotice(tx, {
          type: "usage.limit_reached",
          vendorId,
          resellerId: null,
          subject: { type: "license", ref: "x", name: "x" },
          data: { limit: 1 } as never,
          dedupeKey: "bad",
          at: harness.clock.now(),
        }),
      ),
    ),
  ).rejects.toThrow();
});

test("nobody reads or marks another person's or another vendor's notification", async () => {
  const mine = await vendorWith(harness, ROLES);
  const theirs = await vendorWith(harness, ROLES);
  await emit(harness, mine.vendorId, "usage.limit_reached");
  await emit(harness, theirs.vendorId, "usage.limit_reached");
  await fanOutPendingEvents(harness.deps);
  const first = async (v: typeof mine) =>
    ((await harness.request(v.as("owner"), "GET", "/v1/notifications")).json as Inbox).data[0]?.id;
  const mineId = await first(mine);
  const theirsId = await first(theirs);
  expect((await harness.request(mine.as("owner"), "POST", `/v1/notifications/${theirsId}/read`)).status).toBe(404);
  expect((await harness.request(mine.as("admin"), "POST", `/v1/notifications/${mineId}/read`)).status).toBe(404);
  expect((await harness.request(mine.as("owner"), "GET", "/v1/notifications?cursor=bad")).status).toBe(400);
});

test("pages follow the setting and the cursor, newest first", async () => {
  const { vendorId, as } = await vendorWith(harness, ROLES);
  await harness.sql`insert into instance_settings (key, value) values ('notifications.pageSize', '5'::jsonb)
    on conflict (key) do update set value = excluded.value`;
  for (let index = 0; index < 7; index++) {
    harness.clock.advance(1_000);
    await emit(harness, vendorId, "usage.limit_reached");
  }
  await fanOutPendingEvents(harness.deps);
  const first = (await harness.request(as("owner"), "GET", "/v1/notifications")).json as Inbox;
  expect(first.data).toHaveLength(5);
  const second = (await harness.request(as("owner"), "GET", `/v1/notifications?cursor=${first.nextCursor}`))
    .json as Inbox;
  expect(second.data).toHaveLength(2);
  expect(second.nextCursor).toBeNull();
  expect(new Set([...first.data, ...second.data].map((item) => item.id)).size).toBe(7);
  await harness.sql`delete from instance_settings where key = 'notifications.pageSize'`;
});

test("old history is purged by the retention settings", async () => {
  const { vendorId } = await vendorWith(harness, ROLES);
  await emit(harness, vendorId, "usage.limit_reached", { at: new Date("2025-01-01T00:00:00Z") });
  await fanOutPendingEvents(harness.deps);
  expect(await harness.db.select().from(notifications).where(eq(notifications.vendorId, vendorId))).toHaveLength(2);
  await harness.sql`update notifications set created_at = '2020-01-01' where vendor_id = ${vendorId}`;
  await cleanupNotificationHistory(harness.deps);
  expect(await harness.db.select().from(notifications).where(eq(notifications.vendorId, vendorId))).toHaveLength(0);
  expect(
    await harness.db.select().from(notificationEvents).where(eq(notificationEvents.vendorId, vendorId)),
  ).toHaveLength(0);
});

test("changing preferences is audited", async () => {
  const { vendorId, as } = await vendorWith(harness, ROLES);
  const set = await harness.request(as("owner"), "PUT", "/v1/notification-preferences", {
    items: [{ eventType: "usage.limit_reached", inApp: false, email: true }],
  });
  expect(set.status).toBe(200);
  const recorded = await harness.db
    .select()
    .from(events)
    .where(and(eq(events.vendorId, vendorId), eq(events.action, "notification_preferences.updated")));
  expect(recorded).toHaveLength(1);
});
