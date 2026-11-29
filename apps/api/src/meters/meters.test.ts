import { afterEach, beforeEach, expect, test } from "bun:test";
import { events } from "@marquekey/db/events";
import { usageMeters } from "@marquekey/db/meters";
import { makeCustomer } from "@marquekey/db/testing/customers.factory";
import { fixtureId, seededRandom } from "@marquekey/db/testing/fixtures";
import { makeLicense } from "@marquekey/db/testing/licenses.factory";
import { makeUsageMeter, type UsageMeterRow } from "@marquekey/db/testing/meters.factory";
import { makePlan } from "@marquekey/db/testing/plans.factory";
import { seedProduct } from "@marquekey/db/testing/seed-product";
import { makeUsagePeriod, makeUsageReport } from "@marquekey/db/testing/usage.factory";
import { usagePeriods } from "@marquekey/db/usage";
import { and, eq } from "drizzle-orm";
import { AUTHZ_MATRIX } from "../infra/authz.registry.ts";
import type { Deps } from "../infra/context.ts";
import { ROUTE_MODULES } from "../infra/routes.registry.ts";
import { fixtureContextOf } from "../infra/testing/fixtures.ts";
import { FakeStripe } from "../infra/testing/stripe.fake.ts";
import { useHarness } from "../infra/testing.ts";
import { type MarquekeyIssuer, startMarquekeyIssuer } from "../license/license.test-lab.ts";
import { ownerOf } from "../prices/testing/store-pricing.fixtures.ts";

const harness = useHarness("meters");
const random = seededRandom("meters");
const vendorId = fixtureId(random, "ven_");
let stripe: FakeStripe;
let issuers: MarquekeyIssuer[] = [];
let counter = 0;

beforeEach(() => {
  stripe = new FakeStripe();
  harness.deps.stripe = stripe;
});

afterEach(async () => {
  await Promise.all(issuers.map((issuer) => issuer.close()));
  issuers = [];
});

interface MeterBody {
  id: string;
  key: string;
  status: string;
  unitAmount: number | null;
  plansLimiting: number;
  labels: Record<string, string>;
}

async function newProduct(owner = ownerOf(vendorId)) {
  const created = await harness.request(owner, "POST", "/v1/products", {
    slug: `meters-${counter++}`,
    name: "Meters product",
  });
  return (created.json as { id: string }).id;
}

async function seededProduct() {
  const ctx = await seedProduct(fixtureContextOf(harness, "meters", { vendorId, mode: "test" }));
  return { ctx, productId: ctx.tenant.productId };
}

async function connectStripe(owner = ownerOf(vendorId)) {
  counter += 1;
  const secretKey = `rk_test_Meters${String(counter).padStart(4, "0")}${"x".repeat(24)}`;
  const connected = await harness.request(owner, "POST", "/v1/stripe/connections", { secretKey });
  expect(connected.status).toBe(201);
  return secretKey;
}

async function newMeter(productId: string, extra: Record<string, unknown> = {}, owner = ownerOf(vendorId)) {
  return harness.request(owner, "POST", "/v1/meters", { productId, key: "seats", labels: { en: "Seats" }, ...extra });
}

async function lockedApp() {
  const issuer = await startMarquekeyIssuer(harness.clock.now);
  issuers.push(issuer);
  const deps: Deps = { ...harness.deps, marquekeyPublicKeys: [issuer.publicKey] };
  return harness.withRoutes(ROUTE_MODULES, AUTHZ_MATRIX, deps);
}

async function eventsOf(action: string) {
  const rows = await harness.db
    .select()
    .from(events)
    .where(and(eq(events.vendorId, vendorId), eq(events.action, action)));
  return rows;
}

test("a meter without price is created, read, listed, edited and keeps its key unique while it lives", async () => {
  const owner = ownerOf(vendorId);
  const productId = await newProduct();
  const created = await newMeter(productId, { includedDefault: 10 });
  expect(created.status).toBe(201);
  const meter = created.json as MeterBody;
  expect(meter).toMatchObject({ key: "seats", status: "active", unitAmount: null, plansLimiting: 0 });
  expect((await newMeter(productId)).json).toMatchObject({ code: "meter_key_in_use" });
  const patched = await harness.request(owner, "PATCH", `/v1/meters/${meter.id}`, {
    labels: { en: "Seats", es: "Puestos" },
    maxQuantity: 50,
  });
  expect(patched.status).toBe(200);
  expect((patched.json as MeterBody).labels).toEqual({ en: "Seats", es: "Puestos" });
  const bad = await harness.request(owner, "PATCH", `/v1/meters/${meter.id}`, { minQuantity: 60 });
  expect(bad.json).toMatchObject({ code: "invalid_request" });
  expect((await harness.request(owner, "PATCH", `/v1/meters/${meter.id}`, { key: "other" })).status).toBe(400);
  const listed = await harness.request(owner, "GET", `/v1/meters?productId=${productId}`);
  expect((listed.json as { data: MeterBody[] }).data.map((item) => item.id)).toEqual([meter.id]);
  expect((await harness.request(owner, "GET", `/v1/meters/${meter.id}`)).status).toBe(200);
  expect((await eventsOf("meter.created")).length).toBe(1);
  expect((await eventsOf("meter.updated")).length).toBe(1);
});

test("an archived meter frees its key and drops from the default list", async () => {
  const owner = ownerOf(vendorId);
  const productId = await newProduct();
  const first = (await newMeter(productId)).json as MeterBody;
  const archived = await harness.request(owner, "POST", `/v1/meters/${first.id}/archive`);
  expect(archived.json).toMatchObject({ status: "archived" });
  expect((await newMeter(productId)).status).toBe(201);
  const listed = await harness.request(owner, "GET", `/v1/meters?productId=${productId}&status=all`);
  expect((listed.json as { data: MeterBody[] }).data).toHaveLength(2);
  const active = await harness.request(owner, "GET", `/v1/meters?productId=${productId}`);
  expect((active.json as { data: MeterBody[] }).data).toHaveLength(1);
  expect((await harness.request(owner, "PATCH", `/v1/meters/${first.id}`, { includedDefault: 1 })).json).toMatchObject({
    code: "invalid_request",
  });
  expect((await eventsOf("meter.archived")).length).toBe(1);
});

test("a price needs usage.metering and a Stripe connection; creating, editing and archiving without price never do", async () => {
  const owner = ownerOf(vendorId);
  const productId = await newProduct();
  const app = await lockedApp();
  const free = await app.request(owner, "POST", "/v1/meters", { productId, key: "seats" });
  expect(free.status).toBe(201);
  const meter = free.json as MeterBody;
  const priced = await app.request(owner, "POST", "/v1/meters", { productId, key: "servers", unitAmount: 500 });
  expect(priced.status).toBe(403);
  expect(priced.json).toMatchObject({ code: "feature_not_licensed", capability: "usage.metering" });
  const pricing = await app.request(owner, "PATCH", `/v1/meters/${meter.id}`, { unitAmount: 500 });
  expect(pricing.status).toBe(403);
  expect((await app.request(owner, "PATCH", `/v1/meters/${meter.id}`, { includedDefault: 5 })).status).toBe(200);
  expect((await app.request(owner, "PATCH", `/v1/meters/${meter.id}`, { unitAmount: null })).status).toBe(200);
  expect((await app.request(owner, "POST", `/v1/meters/${meter.id}/archive`)).status).toBe(200);
  const [row] = await harness.db.select().from(usageMeters).where(eq(usageMeters.id, meter.id));
  expect(row?.status).toBe("archived");
});

test("a price without a Stripe connection or with a restricted key missing permissions answers 422 with the list", async () => {
  const owner = ownerOf(vendorId);
  const productId = await newProduct();
  const none = await newMeter(productId, { unitAmount: 500 });
  expect(none.status).toBe(422);
  expect(none.json).toMatchObject({ code: "metering_requires_stripe", reason: "no_connection", missing: [] });
  const secretKey = await connectStripe();
  stripe.denied.set(secretKey, new Set(["/v1/invoiceitems", "/v1/invoice_payments"]));
  const denied = await newMeter(productId, { unitAmount: 500 });
  expect(denied.status).toBe(422);
  const body = denied.json as { code: string; missing: { resource: string; access: string }[]; formUrl: string };
  expect(body.code).toBe("metering_requires_stripe");
  expect(body.missing).toEqual([
    { resource: "invoice_items", access: "write" },
    { resource: "invoice_payments", access: "read" },
  ]);
  expect(body.formUrl).toContain("rak_invoice_item_write");
  expect(await harness.db.select().from(usageMeters).where(eq(usageMeters.productId, productId))).toHaveLength(0);
  stripe.denied.clear();
  const ok = await newMeter(productId, { unitAmount: 500 });
  expect(ok.status).toBe(201);
  expect(ok.json).toMatchObject({ unitAmount: 500 });
  const raised = await harness.request(owner, "PATCH", `/v1/meters/${(ok.json as MeterBody).id}`, { unitAmount: 700 });
  expect(raised.json).toMatchObject({ unitAmount: 700 });
});

test("archiving with open periods waits in archiving, says so again, and force closes them", async () => {
  const owner = ownerOf(vendorId);
  const { ctx, productId } = await seededProduct();
  const plan = await makePlan(ctx);
  const customer = await makeCustomer(ctx);
  const license = await makeLicense(ctx, { plan, customer });
  const created = (await newMeter(productId)).json as MeterBody;
  const meter = { id: created.id } as UsageMeterRow;
  const period = await makeUsagePeriod(ctx, {
    license,
    meter,
    startsAt: new Date(harness.clock.now().getTime() - 86_400_000),
    endsAt: new Date(harness.clock.now().getTime() + 86_400_000),
  });
  const first = await harness.request(owner, "POST", `/v1/meters/${created.id}/archive`);
  expect(first.json).toMatchObject({ status: "archiving" });
  const second = await harness.request(owner, "POST", `/v1/meters/${created.id}/archive`);
  expect(second.status).toBe(409);
  expect(second.json).toMatchObject({ code: "meter_has_open_periods", openPeriods: 1 });
  const forced = await harness.request(owner, "POST", `/v1/meters/${created.id}/archive?force`);
  expect(forced.json).toMatchObject({ status: "archived" });
  const [closed] = await harness.db.select().from(usagePeriods).where(eq(usagePeriods.id, period.id));
  expect(closed).toMatchObject({ status: "exported" });
  expect(closed?.closedAt).not.toBeNull();
  expect((await eventsOf("usage.period_closed")).length).toBe(1);
});

test("force on a priced and licensed meter hands the open periods to the closing and keeps it archiving", async () => {
  const owner = ownerOf(vendorId);
  const { ctx, productId } = await seededProduct();
  await connectStripe();
  const plan = await makePlan(ctx);
  const customer = await makeCustomer(ctx);
  const license = await makeLicense(ctx, { plan, customer });
  const created = (await newMeter(productId, { unitAmount: 300 })).json as MeterBody;
  const period = await makeUsagePeriod(ctx, {
    license,
    meter: { id: created.id } as UsageMeterRow,
    startsAt: new Date(harness.clock.now().getTime() - 86_400_000),
    endsAt: new Date(harness.clock.now().getTime() + 86_400_000),
  });
  const forced = await harness.request(owner, "POST", `/v1/meters/${created.id}/archive?force=true`);
  expect(forced.json).toMatchObject({ status: "archiving" });
  const [row] = await harness.db.select().from(usagePeriods).where(eq(usagePeriods.id, period.id));
  expect(row?.status).toBe("closing");
  expect(row?.endsAt.getTime()).toBeLessThanOrEqual(harness.clock.now().getTime());
});

test("the keys seen in usage reports are suggested for the product and mode only", async () => {
  const owner = ownerOf(vendorId);
  const { ctx, productId } = await seededProduct();
  const now = harness.clock.now();
  await makeUsageReport(ctx, {
    activationId: "act_x",
    reportedAt: now,
    receivedAt: now,
    usage: { seats: 3, servers: 1 },
  });
  await makeUsageReport(ctx, {
    activationId: "act_y",
    reportedAt: new Date(now.getTime() - 60 * 86_400_000),
    receivedAt: new Date(now.getTime() - 60 * 86_400_000),
    usage: { old: 1 },
  });
  const seen = await harness.request(owner, "GET", `/v1/meter-keys?productId=${productId}`);
  expect(seen.json).toEqual({ keys: ["seats", "servers"] });
  const wide = await harness.request(owner, "GET", `/v1/meter-keys?productId=${productId}&days=90`);
  expect((wide.json as { keys: string[] }).keys).toEqual(["old", "seats", "servers"]);
  const live = await harness.request(
    ownerOf(vendorId, { mode: "live" }),
    "GET",
    `/v1/meter-keys?productId=${productId}`,
  );
  expect(live.json).toEqual({ keys: [] });
});

test("the plans of the product that limit the key are counted for the editor warning", async () => {
  const owner = ownerOf(vendorId);
  const productId = await newProduct();
  expect((await harness.request(owner, "POST", `/v1/products/${productId}/limits`, { code: "seats" })).status).toBe(
    201,
  );
  const created = (await newMeter(productId)).json as MeterBody;
  expect(created.plansLimiting).toBe(0);
  const plan = await harness.request(owner, "POST", "/v1/plans", {
    productId,
    slug: "pro",
    name: "Pro",
    limits: { seats: 5 },
  });
  expect(plan.status).toBe(201);
  const read = await harness.request(owner, "GET", `/v1/meters/${created.id}`);
  expect((read.json as MeterBody).plansLimiting).toBe(1);
});

test("another vendor and the other mode see nothing of a meter", async () => {
  const _owner = ownerOf(vendorId);
  const productId = await newProduct();
  const created = (await newMeter(productId)).json as MeterBody;
  const stranger = ownerOf(fixtureId(random, "ven_"));
  const live = ownerOf(vendorId, { mode: "live" });
  for (const actor of [stranger, live]) {
    expect((await harness.request(actor, "GET", `/v1/meters/${created.id}`)).status).toBe(404);
    expect((await harness.request(actor, "PATCH", `/v1/meters/${created.id}`, { includedDefault: 1 })).status).toBe(
      404,
    );
    expect((await harness.request(actor, "POST", `/v1/meters/${created.id}/archive`)).status).toBe(404);
    expect(((await harness.request(actor, "GET", "/v1/meters")).json as { data: unknown[] }).data).toEqual([]);
  }
  expect((await harness.request(stranger, "POST", "/v1/meters", { productId, key: "x" })).status).toBe(404);
  const [row] = await harness.db.select().from(usageMeters).where(eq(usageMeters.id, created.id));
  expect(row).toMatchObject({ status: "active", vendorId });
});

test("the go live checklist asks for prices only when a licensed vendor has active live meters without one", async () => {
  const { goLiveChecks } = await import("./meters.go-live.ts");
  const [check] = goLiveChecks;
  if (!check) {
    throw new Error("no check");
  }
  const live = await seedProduct(fixtureContextOf(harness, "meters-go-live", { vendorId, mode: "live" }));
  const context = { vendorId, product: { id: live.tenant.productId } as never };
  expect(await check.required(harness.deps, context)).toBe(false);
  expect(await check.done(harness.deps, context)).toBe(true);
  const meter = await makeUsageMeter(live, { key: "seats" });
  expect(await check.required(harness.deps, context)).toBe(true);
  expect(await check.done(harness.deps, context)).toBe(false);
  await harness.db
    .update(usageMeters)
    .set({ unitAmount: 100 })
    .where(eq(usageMeters.id, meter.id as string));
  expect(await check.required(harness.deps, context)).toBe(false);
  expect(await check.done(harness.deps, context)).toBe(true);
  await harness.db
    .update(usageMeters)
    .set({ unitAmount: null })
    .where(eq(usageMeters.id, meter.id as string));
  await harness.db
    .update(usageMeters)
    .set({ status: "archived", archivedAt: harness.clock.now() })
    .where(eq(usageMeters.id, meter.id as string));
  expect(await check.required(harness.deps, context)).toBe(false);
});
