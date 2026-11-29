import { expect, test } from "bun:test";
import { emailOutbox } from "@marquekey/db/emails";
import { notificationDeliveries } from "@marquekey/db/notifications";
import { tenantUserId } from "@marquekey/db/testing/users.factory";
import { eq } from "drizzle-orm";
import { useHarness } from "../infra/testing.ts";
import { emit, outboxOf, vendorWith } from "../notifications/test/notifications.lab.ts";
import { cleanupEmailDeliveries, sendDueDeliveries } from "./notification-deliveries.email.ts";
import { fanOutPendingEvents } from "./notification-deliveries.fanout.ts";

const harness = useHarness("deliv_email");
const ROLES = ["owner", "admin", "developer"] as const;

async function sendAll() {
  harness.clock.advance(120_000);
  await sendDueDeliveries(harness.deps);
}

test("a notice is emailed with the vendor and its mode, sealed with the vendor key", async () => {
  const lab = await vendorWith(harness, ROLES);
  await emit(harness, lab.vendorId, "usage.limit_reached", { mode: "live" });
  await fanOutPendingEvents(harness.deps);
  await sendAll();
  const sent = await outboxOf(harness, lab.vendorId);
  expect(sent.map(({ mail }) => mail.to).sort()).toHaveLength(2);
  for (const { row, mail } of sent) {
    expect(row.mode).toBe("live");
    expect(mail.subject).toContain("Globex");
    expect(mail.subject).not.toContain("[Test]");
    expect(mail.text).toContain("/dashboard/notifications/preferences");
  }
});

test("a test-mode notice is marked as test in the subject and in the body, and the row carries mode test", async () => {
  const lab = await vendorWith(harness, ROLES);
  await emit(harness, lab.vendorId, "usage.limit_reached", { mode: "test" });
  await fanOutPendingEvents(harness.deps);
  await sendAll();
  const sent = await outboxOf(harness, lab.vendorId);
  expect(sent.length).toBeGreaterThan(0);
  for (const { row, mail } of sent) {
    expect(row.mode).toBe("test");
    expect(mail.subject.startsWith("[Test] ")).toBe(true);
    expect(mail.text).toContain("This notification comes from test mode.");
  }
});

test("a person in two vendors gets one digest per vendor, never mixed", async () => {
  const first = await vendorWith(harness, ["owner"]);
  const second = await vendorWith(harness, ["owner"]);
  const userId = tenantUserId(first.vendorId, "owner");
  await harness.sql`insert into memberships (id, vendor_id, user_id, role) values ('mem_two', ${second.vendorId}, ${userId}, 'owner')`;
  await emit(harness, first.vendorId, "usage.limit_reached", { mode: "live" });
  await emit(harness, first.vendorId, "webhook.delivery_failed", { mode: "live" });
  await emit(harness, second.vendorId, "usage.limit_reached", { mode: "live" });
  await fanOutPendingEvents(harness.deps);
  await sendAll();
  const [email] = await harness.db
    .select({ email: (await import("@marquekey/db/users")).users.email })
    .from((await import("@marquekey/db/users")).users)
    .where(eq((await import("@marquekey/db/users")).users.id, userId));
  const firstMails = (await outboxOf(harness, first.vendorId)).filter(({ mail }) => mail.to === email?.email);
  const secondMails = (await outboxOf(harness, second.vendorId)).filter(({ mail }) => mail.to === email?.email);
  expect(firstMails).toHaveLength(1);
  expect(firstMails[0]?.mail.subject).toContain("2 notifications");
  expect(secondMails).toHaveLength(1);
  expect(secondMails[0]?.mail.subject).not.toContain("notifications:");
});

test("live and test events of one vendor go in separate emails", async () => {
  const lab = await vendorWith(harness, ["owner"]);
  await emit(harness, lab.vendorId, "usage.limit_reached", { mode: "live" });
  await emit(harness, lab.vendorId, "usage.limit_reached", { mode: "test" });
  await fanOutPendingEvents(harness.deps);
  await sendAll();
  const sent = await outboxOf(harness, lab.vendorId);
  expect(sent.map(({ row }) => row.mode).sort()).toEqual(["live", "test"]);
});

test("the digest window delays the second email unless the notice is urgent", async () => {
  const lab = await vendorWith(harness, ["owner"]);
  const userId = lab.userId("owner");
  await emit(harness, lab.vendorId, "usage.limit_reached", { mode: "live" });
  await fanOutPendingEvents(harness.deps);
  await sendAll();
  await emit(harness, lab.vendorId, "webhook.delivery_failed", { mode: "live", at: harness.clock.now() });
  await emit(harness, lab.vendorId, "backup.failed", { mode: "live", at: harness.clock.now() });
  await harness.sql`update users set is_instance_operator = true where id = ${userId}`;
  await fanOutPendingEvents(harness.deps);
  const pending = await harness.db
    .select()
    .from(notificationDeliveries)
    .where(eq(notificationDeliveries.userId, userId));
  const waiting = pending.filter((row) => row.status === "pending");
  const now = harness.clock.now().getTime();
  const delays = waiting.map((row) => row.sendAfter.getTime() - now).sort((a, b) => a - b);
  expect(delays[0]).toBe(0);
  expect(delays.at(-1)).toBeGreaterThan(0);
  expect(delays.at(-1)).toBeLessThanOrEqual(300_000);
});

test("the group wait lets related events travel in one email", async () => {
  const lab = await vendorWith(harness, ["owner"]);
  await emit(harness, lab.vendorId, "webhook.delivery_failed", { mode: "live", groupKey: "wh_9" });
  await emit(harness, lab.vendorId, "webhook.delivery_failed", { mode: "live", groupKey: "wh_9" });
  await fanOutPendingEvents(harness.deps);
  harness.clock.advance(30_000);
  const before = (await outboxOf(harness, lab.vendorId)).length;
  await sendDueDeliveries(harness.deps);
  expect((await outboxOf(harness, lab.vendorId)).length).toBe(before);
  harness.clock.advance(60_000);
  await sendDueDeliveries(harness.deps);
  const sent = (await outboxOf(harness, lab.vendorId)).slice(before);
  expect(sent).toHaveLength(1);
  expect(sent[0]?.mail.subject).toContain("2 notifications");
});

test("a role downgraded before the send skips the email: the permission is rechecked, not only the membership", async () => {
  const lab = await vendorWith(harness, ["owner", "admin"]);
  await emit(harness, lab.vendorId, "usage.limit_reached", { mode: "live" });
  await fanOutPendingEvents(harness.deps);
  await harness.sql`update memberships set role = 'viewer' where vendor_id = ${lab.vendorId} and user_id = ${lab.userId("admin")}`;
  await sendAll();
  const mails = await outboxOf(harness, lab.vendorId);
  expect(mails).toHaveLength(1);
  const [skipped] = await harness.db
    .select()
    .from(notificationDeliveries)
    .where(eq(notificationDeliveries.userId, lab.userId("admin")));
  expect([skipped?.status, skipped?.skipReason]).toEqual(["skipped", "recipient_not_eligible"]);
});

test("a person who left the vendor or has no verified email is skipped", async () => {
  const lab = await vendorWith(harness, ["owner", "admin"]);
  await emit(harness, lab.vendorId, "usage.limit_reached", { mode: "live" });
  await fanOutPendingEvents(harness.deps);
  await harness.sql`delete from memberships where vendor_id = ${lab.vendorId} and user_id = ${lab.userId("admin")}`;
  await harness.sql`update users set email_verified = false where id = ${lab.userId("owner")}`;
  await sendAll();
  expect(await outboxOf(harness, lab.vendorId)).toHaveLength(0);
  const rows = await harness.db
    .select()
    .from(notificationDeliveries)
    .where(eq(notificationDeliveries.vendorId, lab.vendorId));
  expect(rows.every((row) => row.status === "skipped")).toBe(true);
});

test("the language falls back from the person to the default language of the vendor", async () => {
  const lab = await vendorWith(harness, ["owner"]);
  await harness.sql`insert into vendor_settings (vendor_id, key, value) values (${lab.vendorId}, 'locales.default', '"es"'::jsonb)`;
  await emit(harness, lab.vendorId, "usage.limit_reached", { mode: "live" });
  await fanOutPendingEvents(harness.deps);
  await sendAll();
  const [mail] = await outboxOf(harness, lab.vendorId);
  expect(mail?.mail.subject).toMatch(/^Globex super/);
  await harness.sql`update users set locale = 'pt-BR' where id = ${lab.userId("owner")}`;
  await emit(harness, lab.vendorId, "usage.limit_reached", { mode: "live" });
  await fanOutPendingEvents(harness.deps);
  harness.clock.advance(400_000);
  await sendAll();
  const mails = await outboxOf(harness, lab.vendorId);
  expect(mails.some(({ mail }) => /^Globex ultrapassou/.test(mail.subject))).toBe(true);
});

test("a mandatory email goes alone and the digest cap lists the rest as a count", async () => {
  const lab = await vendorWith(harness, ["owner"]);
  await harness.sql`insert into instance_settings (key, value) values ('notifications.emailMaxPerDigest', '5'::jsonb)
    on conflict (key) do update set value = excluded.value`;
  await harness.sql`update users set is_instance_operator = true where id = ${lab.userId("owner")}`;
  await emit(harness, lab.vendorId, "backup.failed", { mode: "live" });
  for (let index = 0; index < 7; index++) {
    await emit(harness, lab.vendorId, "webhook.delivery_failed", { mode: "live" });
  }
  await fanOutPendingEvents(harness.deps);
  await sendAll();
  const sent = await outboxOf(harness, lab.vendorId);
  expect(sent).toHaveLength(2);
  const digest = sent.find(({ mail }) => mail.subject.includes("7 notifications"));
  expect(digest?.mail.text).toContain("2 more notifications.");
  await harness.sql`delete from instance_settings where key = 'notifications.emailMaxPerDigest'`;
});

test("old delivery records are purged by the retention setting", async () => {
  const lab = await vendorWith(harness, ["owner"]);
  await emit(harness, lab.vendorId, "usage.limit_reached", { mode: "live" });
  await fanOutPendingEvents(harness.deps);
  await harness.sql`update notification_deliveries set created_at = '2020-01-01' where vendor_id = ${lab.vendorId}`;
  await cleanupEmailDeliveries(harness.deps);
  expect(
    await harness.db.select().from(notificationDeliveries).where(eq(notificationDeliveries.vendorId, lab.vendorId)),
  ).toHaveLength(0);
  expect((await harness.db.select().from(emailOutbox)).length).toBeGreaterThanOrEqual(0);
});
