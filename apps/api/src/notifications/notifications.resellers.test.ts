import { afterEach, beforeEach, expect, test } from "bun:test";
import { chatMessages } from "@marquekey/db/chat-integrations";
import { resellerMembers } from "@marquekey/db/enterprise/resellers";
import { events } from "@marquekey/db/events";
import { instanceLicense } from "@marquekey/db/instance";
import { licenses } from "@marquekey/db/licenses";
import { notificationDeliveries, notificationPreferences, notifications } from "@marquekey/db/notifications";
import { orders } from "@marquekey/db/orders";
import { resellers } from "@marquekey/db/resellers";
import { makeChatIntegration } from "@marquekey/db/testing/chat-integrations.factory";
import type { CustomerRow } from "@marquekey/db/testing/customers.factory";
import { makeEnvironment } from "@marquekey/db/testing/environments.factory";
import { seededRandom } from "@marquekey/db/testing/fixtures";
import type { LicenseRow } from "@marquekey/db/testing/licenses.factory";
import { makeOrder } from "@marquekey/db/testing/orders.factory";
import { makeReseller } from "@marquekey/db/testing/resellers.factory";
import type { StripeConnectionRow } from "@marquekey/db/testing/stripe.factory";
import { makeSubscription } from "@marquekey/db/testing/subscriptions.factory";
import { tenantUserId } from "@marquekey/db/testing/users.factory";
import { users } from "@marquekey/db/users";
import { addDays, SECONDS } from "@marquekey/platform/time";
import { and, eq } from "drizzle-orm";
import type { StripeSubscription } from "../infra/stripe.ts";
import { type Partner, resellerShops, type Vendor } from "../infra/testing/reseller-shops.ts";
import { FakeStripe } from "../infra/testing/stripe.fake.ts";
import { type TestPrincipal, useHarness } from "../infra/testing.ts";
import { sendExpiringNotices } from "../licenses/licenses.expiry.ts";
import { sendDueDeliveries } from "../notification-deliveries/notification-deliveries.email.ts";
import { fanOutPendingEvents } from "../notification-deliveries/notification-deliveries.fanout.ts";
import { markMismatch, type OrderRow } from "../stripe-events/stripe-events.fulfillment.ts";
import { deliver, StripeWorld } from "../stripe-events/testing/stripe-events.fixtures.ts";
import { emit, outboxOf } from "./test/notifications.lab.ts";

const harness = useHarness("notifications_resellers");
const { vendor, partner } = resellerShops(harness);
const random = seededRandom("notifications-resellers");
let stripe: FakeStripe;
let world: StripeWorld;

beforeEach(() => {
  stripe = new FakeStripe();
  harness.deps.stripe = stripe;
  world = new StripeWorld(stripe, random.bytes(3).toString("hex"));
});

afterEach(async () => {
  await harness.db.delete(instanceLicense);
});

type Inbox = { data: { type: string; title: string; text: string; subject: { ref: string } }[] };

const ownerOf = (setup: Vendor) => tenantUserId(setup.scope.vendorId, "owner");

async function adminOf(shop: Partner) {
  const [member] = await harness.db.select().from(resellerMembers).where(eq(resellerMembers.resellerId, shop.id));
  if (!member) {
    throw new Error("the reseller has no member");
  }
  return member.userId;
}

const inboxRows = (userId: string) => harness.db.select().from(notifications).where(eq(notifications.userId, userId));

const deliveryRows = (userId: string) =>
  harness.db.select().from(notificationDeliveries).where(eq(notificationDeliveries.userId, userId));

async function inboxOf(principal: TestPrincipal) {
  const answer = await harness.request(principal, "GET", "/v1/notifications");
  expect([answer.status, answer.status === 200 ? "" : answer.text]).toEqual([200, ""]);
  return answer.json as Inbox;
}

async function unreadOf(principal: TestPrincipal) {
  const answer = await harness.request(principal, "GET", "/v1/notifications/unread-count");
  expect([answer.status, answer.status === 200 ? "" : answer.text]).toEqual([200, ""]);
  return (answer.json as { count: number }).count;
}

const chatRows = (setup: Vendor) =>
  harness.db.select().from(chatMessages).where(eq(chatMessages.vendorId, setup.scope.vendorId));

function setAccess(shop: Partner, vendorAccess: "aggregate" | "full") {
  return harness.db.update(resellers).set({ vendorAccess }).where(eq(resellers.id, shop.id));
}

async function failPayment(shop: Partner, kind: "license" | "reseller" = "license") {
  const stripeSubscriptionId = world.id("sub");
  await makeSubscription(shop.ctx, {
    license: kind === "license" ? ({ id: shop.licenseId } as LicenseRow) : null,
    connection: { id: shop.connectionId } as StripeConnectionRow,
    stripeSubscriptionId,
    resellerId: shop.id,
    kind,
  });
  stripe.subscriptions.set(stripeSubscriptionId, {
    id: stripeSubscriptionId,
    status: "past_due",
    metadata: {},
    items: { data: [] },
  } as unknown as StripeSubscription);
  const start = Math.floor(harness.clock.now().getTime() / 1000);
  const { invoiceId } = world.invoice(stripeSubscriptionId, { start, end: start + 86_400 }, 4900, "open");
  const answer = await deliver(harness, stripe, shop.connectionId, {
    id: world.id("evt"),
    type: "invoice.payment_failed",
    object: invoiceId,
  });
  expect([answer.status, answer.status === 200 ? "" : answer.text]).toEqual([200, ""]);
  await fanOutPendingEvents(harness.deps);
}

const LEAK = /northwind|marquekey/i;

async function sendDigests() {
  harness.clock.advance(SECONDS.day * 1000);
  await sendDueDeliveries(harness.deps);
}

async function mailsTo(setup: Vendor, userId: string) {
  const [user] = await harness.db.select().from(users).where(eq(users.id, userId));
  const mails = await outboxOf(harness, setup.scope.vendorId);
  return mails.filter(({ mail }) => mail.to === user?.email);
}

test("with aggregate a reseller's payment.failed reaches its users and none of the vendor's", async () => {
  const setup = await vendor();
  const shop = await partner(setup);
  await makeChatIntegration(setup.ctx, { eventTypes: ["payment.failed"] });
  await failPayment(shop);
  expect(await inboxRows(ownerOf(setup))).toHaveLength(0);
  expect(await deliveryRows(ownerOf(setup))).toHaveLength(0);
  expect(await chatRows(setup)).toEqual([]);
  expect((await inboxOf(setup.owner)).data).toEqual([]);
  expect(await unreadOf(setup.owner)).toBe(0);
  const inbox = await inboxOf(shop.admin);
  expect(inbox.data.map((item) => item.type)).toEqual(["payment.failed"]);
  expect(JSON.stringify(inbox.data)).toContain("Contoso");
  expect(await unreadOf(shop.admin)).toBe(1);
});

test("the email of a reseller's user carries the reseller's brand and sender, and is delivered in test mode", async () => {
  const setup = await vendor();
  const shop = await partner(setup);
  await failPayment(shop);
  await sendDigests();
  const [sent, ...others] = await mailsTo(setup, await adminOf(shop));
  expect(others).toEqual([]);
  expect(sent?.row.status).toBe("pending");
  expect(sent?.row.countsTowardQuota).toBe(false);
  expect(sent?.mail).toMatchObject({
    fromName: "Globex",
    fromAddress: "care@globex.test",
    replyTo: "care@globex.test",
  });
  expect(sent?.mail.subject).not.toMatch(LEAK);
  expect(sent?.mail.text).not.toMatch(LEAK);
  expect(sent?.mail.html).not.toMatch(LEAK);
  expect(sent?.mail.html).toContain("Globex");
  expect(await mailsTo(setup, ownerOf(setup))).toEqual([]);
});

test("with full the vendor's users also get it under the vendor's brand; chat stays out", async () => {
  const setup = await vendor();
  const shop = await partner(setup);
  await setAccess(shop, "full");
  await makeChatIntegration(setup.ctx, { eventTypes: ["payment.failed"] });
  await failPayment(shop);
  expect(await inboxRows(ownerOf(setup))).toHaveLength(1);
  const seen = await inboxOf(setup.owner);
  expect(seen.data.map((item) => item.type)).toEqual(["payment.failed"]);
  expect(JSON.stringify(seen.data)).toContain("Contoso");
  expect((await inboxOf(shop.admin)).data.map((item) => item.type)).toEqual(["payment.failed"]);
  expect(await chatRows(setup)).toEqual([]);
  await sendDigests();
  const [sent] = await mailsTo(setup, ownerOf(setup));
  expect(sent?.mail).toMatchObject({ fromName: "Northwind", replyTo: "help@northwind.test" });
  const [own] = await mailsTo(setup, await adminOf(shop));
  expect(own?.mail).toMatchObject({ fromName: "Globex" });
});

test("taking full back hides the inbox rows and stops the emails still waiting", async () => {
  const setup = await vendor();
  const shop = await partner(setup);
  await setAccess(shop, "full");
  await failPayment(shop);
  await setAccess(shop, "aggregate");
  expect((await inboxOf(setup.owner)).data).toEqual([]);
  expect(await unreadOf(setup.owner)).toBe(0);
  const [hidden] = await inboxRows(ownerOf(setup));
  const read = await harness.request(setup.owner, "POST", `/v1/notifications/${hidden?.id}/read`);
  expect(read.status).toBe(404);
  expect((await harness.request(setup.owner, "POST", "/v1/notifications/read-all")).status).toBe(200);
  expect((await inboxRows(ownerOf(setup)))[0]?.readAt).toBeNull();
  await sendDigests();
  expect(await mailsTo(setup, ownerOf(setup))).toEqual([]);
  const [skipped] = await deliveryRows(ownerOf(setup));
  expect(skipped).toMatchObject({ status: "skipped", skipReason: "recipient_not_eligible" });
  expect((await mailsTo(setup, await adminOf(shop))).length).toBe(1);
});

test("a reseller's member marks its own notices read", async () => {
  const setup = await vendor();
  const shop = await partner(setup);
  await failPayment(shop);
  const [own] = await inboxRows(await adminOf(shop));
  const read = await harness.request(shop.admin, "POST", `/v1/notifications/${own?.id}/read`);
  expect([read.status, read.status === 200 ? "" : read.text]).toEqual([200, ""]);
  expect(await unreadOf(shop.admin)).toBe(0);
});

test("a notice of the vendor stays with the vendor, and one reseller never sees another's", async () => {
  const setup = await vendor();
  const globex = await partner(setup);
  const initech = await partner(setup, "Initech");
  await emit(harness, setup.scope.vendorId, "kms_key.failed");
  await failPayment(globex);
  expect((await inboxOf(setup.owner)).data.map((item) => item.type)).toEqual(["kms_key.failed"]);
  expect((await inboxOf(globex.admin)).data.map((item) => item.type)).toEqual(["payment.failed"]);
  expect((await inboxOf(initech.admin)).data).toEqual([]);
});

test("the failed payment of the reseller's own plan with the vendor is a notice of the vendor", async () => {
  const setup = await vendor();
  const shop = await partner(setup);
  await failPayment(shop, "reseller");
  expect((await inboxOf(setup.owner)).data.map((item) => item.type)).toEqual(["payment.failed"]);
  expect((await inboxOf(shop.admin)).data).toEqual([]);
});

test("a notice that no reseller can own is refused at the source", async () => {
  const setup = await vendor();
  const shop = await partner(setup);
  await expect(emit(harness, setup.scope.vendorId, "kms_key.failed", { resellerId: shop.id })).rejects.toThrow(
    "not a notice of a reseller",
  );
});

test("order.mismatch of a reseller's order goes to the reseller", async () => {
  const setup = await vendor();
  const shop = await partner(setup);
  const order = (await makeOrder(shop.ctx, {
    customer: { id: shop.customerId } as CustomerRow,
    connection: { id: shop.connectionId } as StripeConnectionRow,
    resellerId: shop.id,
    terms: { request: {} },
  })) as OrderRow;
  const [stored] = await harness.db.select().from(orders).where(eq(orders.id, order.id));
  await harness.db.transaction((tx) =>
    markMismatch(tx, stored as OrderRow, "amount_mismatch", null, harness.clock.now()),
  );
  await fanOutPendingEvents(harness.deps);
  expect((await inboxOf(setup.owner)).data).toEqual([]);
  const inbox = await inboxOf(shop.admin);
  expect(inbox.data.map((item) => item.type)).toEqual(["order.mismatch"]);
  expect(JSON.stringify(inbox.data)).toContain("Contoso");
});

test("license.expiring of a reseller's license goes to the reseller", async () => {
  const setup = await vendor();
  const shop = await partner(setup);
  await harness.db
    .update(licenses)
    .set({ term: "fixed", contractEndsAt: addDays(harness.clock.now(), 7) })
    .where(eq(licenses.id, shop.licenseId));
  await sendExpiringNotices(harness.deps);
  await fanOutPendingEvents(harness.deps);
  expect((await inboxOf(setup.owner)).data).toEqual([]);
  expect((await inboxOf(shop.admin)).data.map((item) => item.type)).toEqual(["license.expiring"]);
});

test("preferences of a reseller's member cover only its notices and are its own", async () => {
  const setup = await vendor();
  const shop = await partner(setup);
  const listed = await harness.request(shop.admin, "GET", "/v1/notification-types");
  expect(listed.status).toBe(200);
  const types = (listed.json as { groups: { types: { type: string; isEligible: boolean }[] }[] }).groups.flatMap(
    (group) => group.types,
  );
  expect(types.find((item) => item.type === "stripe.connection_lost")?.isEligible).toBe(true);
  expect(types.map((item) => item.type)).not.toContain("vendor.plan_usage");
  expect(types.map((item) => item.type)).not.toContain("kms_key.failed");
  const refused = await harness.request(shop.admin, "PUT", "/v1/notification-preferences", {
    items: [{ eventType: "kms_key.failed", inApp: true, email: false }],
  });
  expect(refused.status).toBe(422);
  const saved = await harness.request(shop.admin, "PUT", "/v1/notification-preferences", {
    items: [{ eventType: "payment.failed", inApp: true, email: false }],
  });
  expect([saved.status, saved.status === 200 ? "" : saved.text]).toEqual([200, ""]);
  const changed = await harness.request(shop.admin, "PUT", "/v1/notification-preferences", {
    items: [{ eventType: "payment.failed", inApp: true, email: false }],
  });
  expect(changed.status).toBe(200);
  await failPayment(shop);
  const adminId = await adminOf(shop);
  expect(await inboxRows(adminId)).toHaveLength(1);
  expect(await deliveryRows(adminId)).toHaveLength(0);
  const [audited] = await harness.db
    .select()
    .from(events)
    .where(and(eq(events.vendorId, setup.scope.vendorId), eq(events.action, "notification_preferences.updated")));
  expect(audited?.resellerId).toBe(shop.id);
});

test("removing a reseller's member removes its notices, deliveries and preferences", async () => {
  const setup = await vendor();
  const shop = await partner(setup);
  await failPayment(shop);
  const adminId = await adminOf(shop);
  await harness.request(shop.admin, "PUT", "/v1/notification-preferences", {
    items: [{ eventType: "payment.failed", inApp: true, email: true }],
  });
  await harness.db.delete(resellerMembers).where(eq(resellerMembers.userId, adminId));
  expect(await inboxRows(adminId)).toEqual([]);
  expect(await deliveryRows(adminId)).toEqual([]);
  expect(
    await harness.db.select().from(notificationPreferences).where(eq(notificationPreferences.userId, adminId)),
  ).toEqual([]);
});

test("a recipient must be a member of the vendor or of the reseller of the row", async () => {
  const setup = await vendor();
  const shop = await partner(setup);
  await failPayment(shop);
  const [row] = await inboxRows(await adminOf(shop));
  const insert = (id: string, userId: string, resellerId: string | null) => harness.sql`
    insert into notifications (id, vendor_id, user_id, reseller_id, notification_event_id)
    values (${id}, ${setup.scope.vendorId}, ${userId}, ${resellerId}, ${row?.notificationEventId ?? ""})`;
  await expect(insert("ntf_stranger", await adminOf(shop), null)).rejects.toThrow();
  await expect(insert("ntf_outsider", ownerOf(setup), shop.id)).rejects.toThrow();
});

test("a reseller that lives in an environment gets its notices in that environment", async () => {
  const setup = await vendor();
  await makeEnvironment(setup.ctx, { slug: "qa", mode: "e_qa", name: "QA" });
  const reseller = await makeReseller(setup.ctx, { mode: "e_qa", id: "rsl_environment0000000000", slug: "qa-partner" });
  const principal: TestPrincipal = {
    vendorId: setup.scope.vendorId,
    mode: "e_qa",
    resellerId: reseller.id,
    credential: "cookie",
    resellerRole: "reseller_admin",
  };
  await harness.request(principal, "GET", "/v1/notifications/unread-count");
  await emit(harness, setup.scope.vendorId, "usage.limit_reached", { resellerId: reseller.id, mode: "test" });
  await fanOutPendingEvents(harness.deps);
  expect((await inboxOf(principal)).data.map((item) => item.type)).toEqual(["usage.limit_reached"]);
  expect((await inboxOf(setup.owner)).data).toEqual([]);
});
