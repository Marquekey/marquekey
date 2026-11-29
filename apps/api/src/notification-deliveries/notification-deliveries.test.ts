import { expect, test } from "bun:test";
import { notificationDeliveries, notificationEvents, notifications } from "@marquekey/db/notifications";
import { and, eq } from "drizzle-orm";
import { useHarness } from "../infra/testing.ts";
import { emit, vendorWith } from "../notifications/test/notifications.lab.ts";
import { fanOutPendingEvents } from "./notification-deliveries.fanout.ts";

const harness = useHarness("deliv");
const ROLES = ["owner", "admin", "developer", "viewer"] as const;

const inboxOf = (userId: string) => harness.db.select().from(notifications).where(eq(notifications.userId, userId));
const deliveriesOf = (vendorId: string) =>
  harness.db.select().from(notificationDeliveries).where(eq(notificationDeliveries.vendorId, vendorId));

test("people who hold the permission only in test are eligible but off by default in live", async () => {
  const lab = await vendorWith(harness, ROLES);
  await emit(harness, lab.vendorId, "webhook.delivery_failed", { mode: "live" });
  await fanOutPendingEvents(harness.deps);
  expect(await inboxOf(lab.userId("owner"))).toHaveLength(1);
  expect(await inboxOf(lab.userId("admin"))).toHaveLength(1);
  expect(await inboxOf(lab.userId("developer"))).toHaveLength(0);
  expect(await inboxOf(lab.userId("viewer"))).toHaveLength(0);
  const set = await harness.request(lab.as("developer"), "PUT", "/v1/notification-preferences", {
    items: [{ eventType: "webhook.delivery_failed", inApp: true, email: false }],
  });
  expect(set.status).toBe(200);
  await emit(harness, lab.vendorId, "webhook.delivery_failed", { mode: "live" });
  await fanOutPendingEvents(harness.deps);
  expect(await inboxOf(lab.userId("developer"))).toHaveLength(1);
});

test("a preference of off wins over the default", async () => {
  const lab = await vendorWith(harness, ROLES);
  await harness.request(lab.as("admin"), "PUT", "/v1/notification-preferences", {
    items: [{ eventType: "usage.limit_reached", inApp: false, email: false }],
  });
  await emit(harness, lab.vendorId, "usage.limit_reached");
  await fanOutPendingEvents(harness.deps);
  expect(await inboxOf(lab.userId("admin"))).toHaveLength(0);
  expect(await inboxOf(lab.userId("owner"))).toHaveLength(1);
});

test("the fan-out is idempotent: an event already fanned out is not sent again", async () => {
  const lab = await vendorWith(harness, ROLES);
  await emit(harness, lab.vendorId, "usage.limit_reached");
  await fanOutPendingEvents(harness.deps);
  await fanOutPendingEvents(harness.deps);
  expect(await inboxOf(lab.userId("owner"))).toHaveLength(1);
  expect(await deliveriesOf(lab.vendorId)).toHaveLength(2);
  const [event] = await harness.db
    .select()
    .from(notificationEvents)
    .where(eq(notificationEvents.vendorId, lab.vendorId));
  expect(event?.fannedOutAt).not.toBeNull();
});

test("an event whose data no longer matches its schema is marked done and logged", async () => {
  const lab = await vendorWith(harness, ROLES);
  await emit(harness, lab.vendorId, "usage.limit_reached");
  await harness.sql`update notification_events set data = '{}'::jsonb where vendor_id = ${lab.vendorId}`;
  const lines: string[] = [];
  await fanOutPendingEvents({ ...harness.deps, log: (event) => void lines.push(event) });
  expect(lines).toEqual(["notifications.fanout.invalid"]);
  expect(await inboxOf(lab.userId("owner"))).toHaveLength(0);
});

test("a fan-out that keeps failing stops after the attempts of the setting and is logged once", async () => {
  const lab = await vendorWith(harness, ROLES);
  await harness.sql`insert into instance_settings (key, value) values ('notifications.fanoutMaxAttempts', '3'::jsonb)
    on conflict (key) do update set value = excluded.value`;
  await harness.sql`create or replace function notifications_boom() returns trigger language plpgsql as $$ begin raise exception 'boom'; end $$`;
  await harness.sql`create trigger notifications_boom before insert on notifications for each row execute function notifications_boom()`;
  try {
    await emit(harness, lab.vendorId, "usage.limit_reached");
    const lines: string[] = [];
    const deps = { ...harness.deps, log: (event: string) => void lines.push(event) };
    for (let run = 0; run < 5; run++) {
      await fanOutPendingEvents(deps);
    }
    expect(lines.filter((line) => line === "notifications.fanout.abandoned")).toHaveLength(1);
    const [event] = await harness.db
      .select()
      .from(notificationEvents)
      .where(eq(notificationEvents.vendorId, lab.vendorId));
    expect([event?.fanoutAttempts, event?.fannedOutAt === null]).toEqual([3, false]);
  } finally {
    await harness.sql`drop trigger notifications_boom on notifications`;
    await harness.sql`delete from instance_settings where key = 'notifications.fanoutMaxAttempts'`;
  }
});

test("related events with a group key wait for the group window; urgent ones do not", async () => {
  const lab = await vendorWith(harness, ROLES);
  await emit(harness, lab.vendorId, "webhook.delivery_failed", { groupKey: "wh_1" });
  await emit(harness, lab.vendorId, "backup.failed");
  await fanOutPendingEvents(harness.deps);
  const rows = await deliveriesOf(lab.vendorId);
  const waits = rows.map((row) => row.sendAfter.getTime() - harness.clock.now().getTime());
  expect(waits.filter((wait) => wait === 60_000).length).toBe(2);
  expect(rows).toHaveLength(2);
});

test("listing the types for a role marks what it cannot receive", async () => {
  const lab = await vendorWith(harness, ROLES);
  type Types = { groups: { types: { type: string; isEligible: boolean }[] }[] };
  const flat = (json: unknown) => (json as Types).groups.flatMap((group) => group.types);
  const viewer = await harness.request(lab.as("viewer"), "GET", "/v1/notification-types");
  expect(flat(viewer.json).find((item) => item.type === "usage.limit_reached")?.isEligible).toBe(false);
  const owner = await harness.request(lab.as("owner"), "GET", "/v1/notification-types");
  expect(flat(owner.json).find((item) => item.type === "usage.limit_reached")?.isEligible).toBe(true);
  const refused = await harness.request(lab.as("developer"), "PUT", "/v1/notification-preferences", {
    items: [{ eventType: "usage.limit_reached", inApp: true, email: false }],
  });
  expect([refused.status, (refused.json as { code: string }).code]).toEqual([422, "notification_not_eligible"]);
  const unknown = await harness.request(lab.as("owner"), "PUT", "/v1/notification-preferences", {
    items: [{ eventType: "nope", inApp: true, email: true }],
  });
  expect(unknown.status).toBe(400);
  await harness.sql`update users set is_instance_operator = true where id = ${lab.userId("admin")}`;
  const mandatory = await harness.request(lab.as("admin"), "PUT", "/v1/notification-preferences", {
    items: [{ eventType: "backup.failed", inApp: true, email: false }],
  });
  expect([mandatory.status, (mandatory.json as { code: string }).code]).toEqual([422, "mandatory_notification"]);
});

test("a delivery is per event and person: the pair is unique", async () => {
  const lab = await vendorWith(harness, ROLES);
  await emit(harness, lab.vendorId, "usage.limit_reached");
  await fanOutPendingEvents(harness.deps);
  const [delivery] = await deliveriesOf(lab.vendorId);
  expect(delivery).toBeDefined();
  const again = harness.sql`insert into notification_deliveries (id, vendor_id, notification_event_id, user_id, status, send_after)
    values ('ndl_dup', ${lab.vendorId}, ${delivery?.notificationEventId ?? ""}, ${delivery?.userId ?? ""}, 'pending', now())`;
  await expect(again).rejects.toThrow();
  expect(
    await harness.db
      .select()
      .from(notificationDeliveries)
      .where(and(eq(notificationDeliveries.vendorId, lab.vendorId), eq(notificationDeliveries.status, "pending"))),
  ).toHaveLength(2);
});
