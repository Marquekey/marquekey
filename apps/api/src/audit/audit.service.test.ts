import { expect, test } from "bun:test";
import { events } from "@marquekey/db/events";
import { orders } from "@marquekey/db/orders";
import { makeActivation } from "@marquekey/db/testing/activations.factory";
import { fixtureId, seededRandom } from "@marquekey/db/testing/fixtures";
import { makeOrder } from "@marquekey/db/testing/orders.factory";
import { makeStripeConnection } from "@marquekey/db/testing/stripe.factory";
import { makeSubscription } from "@marquekey/db/testing/subscriptions.factory";
import { makeWebhook } from "@marquekey/db/testing/webhooks.factory";
import { webhookDeliveries } from "@marquekey/db/webhooks";
import { eq, inArray } from "drizzle-orm";
import { resellerShops } from "../infra/testing/reseller-shops.ts";
import { useHarness } from "../infra/testing.ts";
import { requestStripeCancel } from "../licenses/licenses.stripe-cancel.ts";
import { expireOrder } from "../stripe-connections/stripe-connections.checkouts.ts";
import { type EventAction, type RecordedEvent, recordEvent } from "./audit.service.ts";

const harness = useHarness("audit_reseller");
const { vendor, partner } = resellerShops(harness);

type Subject = Pick<RecordedEvent, "action" | "licenseId" | "customerId" | "data">;

const SUBJECT_ACTIONS: EventAction[] = [
  "license.key_sent",
  "activation.slot_released",
  "order.expired",
  "subscription.updated",
  "customer.updated",
];

async function recorded(subjects: Subject[], at: Date, scope: { vendorId: string; productId: string }) {
  const ids = await harness.db.transaction(async (tx) => {
    const written: string[] = [];
    for (const subject of subjects) {
      written.push(await recordEvent(tx, { type: "system" }, { ...subject, ...scope, mode: "test", at }));
    }
    return written;
  });
  const rows = await harness.db
    .select({ id: events.id, resellerId: events.resellerId })
    .from(events)
    .where(inArray(events.id, ids));
  const byId = new Map(rows.map((row) => [row.id, row.resellerId]));
  return { ids, resellers: ids.map((id) => byId.get(id)) };
}

test("an event about data of a reseller records the reseller when the emitter leaves it out", async () => {
  const setup = await vendor();
  const shop = await partner(setup);
  const activation = await makeActivation(shop.ctx, { license: { id: shop.licenseId } as never });
  const connection = { id: shop.connectionId } as never;
  const order = await makeOrder(shop.ctx, {
    customer: { id: shop.customerId } as never,
    connection,
    resellerId: shop.id,
    licenseId: shop.licenseId,
  });
  const subscription = await makeSubscription(shop.ctx, {
    license: { id: shop.licenseId } as never,
    connection,
    resellerId: shop.id,
  });
  const vendorHook = await makeWebhook(setup.ctx, { events: SUBJECT_ACTIONS });
  const resellerHook = await makeWebhook(shop.ctx, { events: SUBJECT_ACTIONS });
  const { ids, resellers } = await recorded(
    [
      { action: "license.key_sent", licenseId: shop.licenseId },
      { action: "activation.slot_released", data: { activationId: activation.id } },
      { action: "order.expired", data: { orderId: order.id } },
      { action: "subscription.updated", data: { subscriptionId: subscription.id } },
      { action: "customer.updated", customerId: shop.customerId },
    ],
    harness.clock.now(),
    setup.scope,
  );
  expect(resellers).toEqual(ids.map(() => shop.id));
  const deliveries = await harness.db
    .select({ webhookId: webhookDeliveries.webhookId })
    .from(webhookDeliveries)
    .where(inArray(webhookDeliveries.eventId, ids));
  expect(deliveries.map((row) => row.webhookId)).toEqual(ids.map(() => resellerHook.id));
  expect(deliveries.some((row) => row.webhookId === vendorHook.id)).toBe(false);
  const seenBy = async (principal: typeof setup.owner) => {
    const page = await harness.request(principal, "GET", `/v1/events?productId=${setup.scope.productId}&limit=100`);
    expect(page.status).toBe(200);
    const rows = (page.json as { data: { id: string }[] }).data;
    return rows.map((row) => row.id).filter((id) => ids.includes(id));
  };
  expect(await seenBy(setup.owner)).toEqual([]);
  expect((await seenBy(shop.admin)).sort()).toEqual([...ids].sort());
});

test("an event about data the vendor sells stays with the vendor, also the plan sold to a reseller", async () => {
  const setup = await vendor();
  const shop = await partner(setup);
  const sold = await makeSubscription(setup.ctx, {
    license: null,
    connection: await makeStripeConnection(setup.ctx),
    kind: "reseller",
    resellerId: shop.id,
  });
  const { resellers } = await recorded(
    [
      { action: "license.key_sent", licenseId: setup.license.id },
      { action: "subscription.updated", data: { subscriptionId: sold.id } },
      { action: "customer.updated", customerId: setup.license.customerId },
    ],
    harness.clock.now(),
    setup.scope,
  );
  expect(resellers).toEqual([null, null, null]);
});

test("an expired order and a cancel request of a reseller go to the reseller, not to the aggregate vendor", async () => {
  const setup = await vendor();
  const shop = await partner(setup);
  const order = await makeOrder(shop.ctx, {
    customer: { id: shop.customerId } as never,
    connection: { id: shop.connectionId } as never,
    resellerId: shop.id,
    licenseId: shop.licenseId,
    status: "pending",
  });
  const now = harness.clock.now();
  await harness.db.transaction(async (tx) => {
    const [pending] = await tx.select().from(orders).where(eq(orders.id, order.id));
    await expireOrder(tx, { type: "system" }, pending as typeof orders.$inferSelect, now);
    await requestStripeCancel(
      tx,
      { type: "system" },
      {
        vendorId: setup.scope.vendorId,
        productId: setup.scope.productId,
        mode: "test",
        stripeConnectionId: shop.connectionId,
        stripeSubscriptionId: "sub_auditreseller",
        licenseId: shop.licenseId,
        orderId: order.id,
        reason: "license_revoked",
        resellerId: shop.id,
      },
      now,
    );
  });
  const actionsSeenBy = async (principal: typeof setup.owner) => {
    const page = await harness.request(principal, "GET", `/v1/events?licenseId=${shop.licenseId}`);
    return (page.json as { data: { action: string }[] }).data.map((row) => row.action).sort();
  };
  expect(await actionsSeenBy(setup.owner)).toEqual([]);
  expect(await actionsSeenBy(shop.admin)).toEqual([
    "license.created",
    "order.expired",
    "subscription.cancel_requested",
  ]);
});

test("an event of a person or an API key keeps the truncated IP of the request, and one of the system none", async () => {
  const vendorId = fixtureId(seededRandom("audit-ip"), "ven_");
  for (const [credential, ip, expected] of [
    ["api_key", "198.51.100.23", "198.51.100.0/24"],
    ["cookie", "2001:db8:abcd:12::7", "2001:db8:abcd::/48"],
  ] as const) {
    const created = await harness.request(
      { vendorId, mode: "test", resellerId: null, credential },
      "POST",
      "/v1/customers",
      { name: `Globex ${credential}`, contacts: [{ email: `ops-${credential}@globex.test` }] },
      { ip },
    );
    expect(created.status).toBe(201);
    const customerId = (created.json as { id: string }).id;
    const [row] = await harness.db
      .select({ actorType: events.actorType, ip: events.ipTruncated })
      .from(events)
      .where(eq(events.customerId, customerId));
    expect(row).toEqual({ actorType: credential === "api_key" ? "api_key" : "user", ip: expected });
  }
  const systemId = await harness.db.transaction((tx) =>
    recordEvent(tx, { type: "system" }, { action: "customer.updated", vendorId, at: harness.clock.now() }),
  );
  const [system] = await harness.db.select({ ip: events.ipTruncated }).from(events).where(eq(events.id, systemId));
  expect(system?.ip).toBeNull();
});
