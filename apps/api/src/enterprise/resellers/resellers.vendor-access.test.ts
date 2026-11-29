import { expect, test } from "bun:test";
import { activations } from "@marquekey/db/activations";
import { makeActivation } from "@marquekey/db/testing/activations.factory";
import { makeOrder } from "@marquekey/db/testing/orders.factory";
import { makeSubscription } from "@marquekey/db/testing/subscriptions.factory";
import { eq } from "drizzle-orm";
import { resellerShops } from "../../infra/testing/reseller-shops.ts";
import { type TestPrincipal, useHarness } from "../../infra/testing.ts";

const harness = useHarness("resellers_vendor_access");
const { vendor, partner } = resellerShops(harness);

async function sold() {
  const setup = await vendor();
  const shop = await partner(setup);
  const activation = await makeActivation(shop.ctx, { license: { id: shop.licenseId } as never });
  const connection = { id: shop.connectionId } as never;
  const order = await makeOrder(shop.ctx, {
    customer: { id: shop.customerId } as never,
    connection,
    resellerId: shop.id,
    licenseId: shop.licenseId,
    status: "mismatch",
    mismatchReason: "limit_reached",
  });
  const subscription = await makeSubscription(shop.ctx, {
    license: { id: shop.licenseId } as never,
    connection,
    resellerId: shop.id,
  });
  return { setup, shop, activation, order, subscription };
}

async function listed(principal: TestPrincipal, path: string): Promise<string[]> {
  const page = await harness.request(principal, "GET", path);
  expect(page.status).toBe(200);
  return (page.json as { data: { id: string }[] }).data.map((row) => row.id);
}

async function statusesOf(principal: TestPrincipal, requests: [string, string, unknown?][]) {
  const statuses: number[] = [];
  for (const [method, path, body] of requests) {
    statuses.push((await harness.request(principal, method, path, body)).status);
  }
  return statuses;
}

function writesOf(world: Awaited<ReturnType<typeof sold>>): [string, string, unknown?][] {
  const activation = `/v1/activations/${world.activation.id}`;
  return [
    ["POST", `${activation}/deactivate`],
    ["POST", `${activation}/release-slot`],
    ["POST", `${activation}/accept-epoch`, { epoch: 0 }],
    ["POST", `${activation}/bundle`],
    ["POST", `/v1/orders/${world.order.id}/retry`],
    ["POST", `/v1/subscriptions/${world.subscription.id}/sync`],
  ];
}

test("with aggregate the vendor reads none of the activations, orders and subscriptions of the reseller", async () => {
  const world = await sold();
  const { owner } = world.setup;
  const license = world.shop.licenseId;
  expect(await listed(owner, `/v1/activations?licenseId=${license}`)).toEqual([]);
  expect(await listed(owner, `/v1/orders?licenseId=${license}`)).toEqual([]);
  expect(await listed(owner, `/v1/subscriptions?licenseId=${license}`)).toEqual([]);
  const reads = await statusesOf(owner, [
    ["GET", `/v1/orders/${world.order.id}`],
    ["GET", `/v1/subscriptions/${world.subscription.id}`],
  ]);
  expect(reads).toEqual([404, 404]);
  expect(await statusesOf(owner, writesOf(world))).toEqual([404, 404, 404, 404, 404, 404]);
});

test("with full the vendor reads the activations, orders and subscriptions of the reseller and changes none", async () => {
  const world = await sold();
  const { owner } = world.setup;
  const license = world.shop.licenseId;
  const opened = await harness.request(world.shop.admin, "PATCH", `/v1/resellers/${world.shop.id}`, {
    vendorAccess: "full",
  });
  expect(opened.status).toBe(200);
  expect(await listed(owner, `/v1/activations?licenseId=${license}`)).toEqual([world.activation.id]);
  expect(await listed(owner, `/v1/orders?licenseId=${license}`)).toEqual([world.order.id]);
  expect(await listed(owner, `/v1/subscriptions?licenseId=${license}`)).toEqual([world.subscription.id]);
  const reads = await statusesOf(owner, [
    ["GET", `/v1/orders/${world.order.id}`],
    ["GET", `/v1/subscriptions/${world.subscription.id}`],
  ]);
  expect(reads).toEqual([200, 200]);
  expect(await statusesOf(owner, writesOf(world))).toEqual([404, 404, 404, 404, 404, 404]);
  const [row] = await harness.db.select().from(activations).where(eq(activations.id, world.activation.id));
  expect(row?.status).toBe("active");
  expect(await listed(world.shop.admin, `/v1/activations?licenseId=${license}`)).toEqual([world.activation.id]);
  expect(await listed(world.shop.admin, `/v1/orders?licenseId=${license}`)).toEqual([world.order.id]);
});

test("the vendor reads the plan of a license it can read, never changes it, and the reseller never reads the plans of the vendor", async () => {
  const world = await sold();
  const { owner } = world.setup;
  const plan = `/v1/plans/${world.shop.planId}`;
  expect((await harness.request(owner, "GET", plan)).status).toBe(404);
  const opened = await harness.request(world.shop.admin, "PATCH", `/v1/resellers/${world.shop.id}`, {
    vendorAccess: "full",
  });
  expect(opened.status).toBe(200);
  const license = await harness.request(owner, "GET", `/v1/licenses/${world.shop.licenseId}`);
  expect(license.status).toBe(200);
  expect((license.json as { planId: string }).planId).toBe(world.shop.planId);
  const read = await harness.request(owner, "GET", plan);
  expect(read.status).toBe(200);
  expect((read.json as { id: string }).id).toBe(world.shop.planId);
  expect(await listed(owner, `/v1/plans?productId=${world.setup.plan.productId}`)).not.toContain(world.shop.planId);
  expect((await harness.request(owner, "PATCH", plan, { name: "Taken" })).status).toBe(404);
  expect((await harness.request(owner, "POST", `${plan}/archive`)).status).toBe(404);
  expect((await harness.request(world.shop.admin, "GET", `/v1/plans/${world.setup.plan.id}`)).status).toBe(404);
});
