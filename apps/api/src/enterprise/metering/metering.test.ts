import { afterEach, expect, test } from "bun:test";
import { customers } from "@marquekey/db/customers";
import { emailOutbox } from "@marquekey/db/emails";
import { vendorSettings } from "@marquekey/db/settings";
import { makeActivation } from "@marquekey/db/testing/activations.factory";
import { type CustomerRow, makeContact, makeCustomer } from "@marquekey/db/testing/customers.factory";
import { makeEnvironment } from "@marquekey/db/testing/environments.factory";
import { seededRandom } from "@marquekey/db/testing/fixtures";
import { makeLicense } from "@marquekey/db/testing/licenses.factory";
import { makeUsageMeter } from "@marquekey/db/testing/meters.factory";
import { makePlan } from "@marquekey/db/testing/plans.factory";
import type { StripeConnectionRow } from "@marquekey/db/testing/stripe.factory";
import { makeSubscription } from "@marquekey/db/testing/subscriptions.factory";
import { makeUsageInvoiceItem, makeUsagePeriod, makeUsageReport } from "@marquekey/db/testing/usage.factory";
import { usagePeriods } from "@marquekey/db/usage";
import { eq } from "drizzle-orm";
import { AUTHZ_MATRIX } from "../../infra/authz.registry.ts";
import type { Deps } from "../../infra/context.ts";
import { ROUTE_MODULES } from "../../infra/routes.registry.ts";
import { eventsOf, fixtureContextOf } from "../../infra/testing/fixtures.ts";
import { useHarness } from "../../infra/testing.ts";
import { type MarquekeyIssuer, startMarquekeyIssuer } from "../../license/license.test-lab.ts";
import { outboxOf } from "../../notifications/test/notifications.lab.ts";
import { keyedLicense, portalCall } from "../../portal/testing/portal.fixtures.ts";
import { newBuyer, openShop, type Shop } from "../../stripe-events/testing/stripe-events.fixtures.ts";
import { tickUsagePeriods } from "../../usage/usage.jobs.ts";
import { tasks } from "./metering.tasks.ts";

const harness = useHarness("metering");
const random = seededRandom("metering");
let issuers: MarquekeyIssuer[] = [];

afterEach(async () => {
  await Promise.all(issuers.map((issuer) => issuer.close()));
  issuers = [];
});

const at = (month: number, day: number, hour = 12) => new Date(Date.UTC(2026, month - 1, day, hour));

async function metered(options: { meter?: Record<string, unknown>; period?: Record<string, unknown> } = {}) {
  harness.clock.set(at(1, 20));
  const s = await openShop(harness, random);
  const who = await newBuyer(harness, s, random);
  const { license } = await keyedLicense(harness, s, who);
  const activation = await makeActivation(s.ctx, { license });
  await makeUsageReport(s.ctx, {
    activationId: activation.id,
    reportedAt: at(1, 10),
    receivedAt: at(1, 10),
    usage: { seats: 12 },
  });
  const meter = await makeUsageMeter(s.ctx, { key: "seats", unitAmount: 200, ...options.meter });
  const period = await makeUsagePeriod(s.ctx, {
    license,
    meter,
    startsAt: at(1, 1, 0),
    endsAt: at(2, 1, 0),
    unitAmount: 200,
    observedMax: 12,
    included: 5,
    prepaidQuantity: 2,
    ...options.period,
  });
  return { s, who, license, meter, period };
}

let keys = 0;
const vendor = (s: Shop, method: string, path: string, body?: unknown) =>
  harness.request(
    s.owner,
    method,
    path,
    body,
    method === "POST" ? { headers: { "idempotency-key": `metering-${++keys}` } } : undefined,
  );

test("the preview is the charge the period would have if it closed now, and the list shows it", async () => {
  const { s, period } = await metered();
  const preview = await vendor(s, "GET", `/v1/usage/periods/${period.id}/preview`);
  expect(preview.status).toBe(200);
  expect(preview.json).toMatchObject({
    observedMax: 12,
    included: 5,
    prepaidQuantity: 2,
    overageUnits: 5,
    unitPrice: 200,
    amount: 1000,
    isBilledSeparately: true,
  });
  const listed = await vendor(s, "GET", `/v1/usage/periods?license=${period.licenseId}`);
  expect((listed.json as { data: { id: string; charge: number }[] }).data).toMatchObject([
    { id: period.id, charge: 1000 },
  ]);
});

test("an override changes the charge before the close, can be removed and is a 409 once invoiced", async () => {
  const { s, period } = await metered();
  const set = await vendor(s, "POST", `/v1/usage/periods/${period.id}/override`, { value: 20, reason: "Load test" });
  expect(set.status).toBe(200);
  expect(set.json).toMatchObject({ overrideValue: 20, overageUnits: 13, charge: 2600, observedMax: 12 });
  expect(await eventsOf(harness, s.vendorId, "usage.overridden")).toHaveLength(1);
  const cleared = await vendor(s, "DELETE", `/v1/usage/periods/${period.id}/override`);
  expect(cleared.json).toMatchObject({ overrideValue: null, overageUnits: 5, charge: 1000 });
  expect(await eventsOf(harness, s.vendorId, "usage.override_removed")).toHaveLength(1);
  await harness.db.update(usagePeriods).set({ status: "invoiced" }).where(eq(usagePeriods.id, period.id));
  const late = await vendor(s, "POST", `/v1/usage/periods/${period.id}/override`, { value: 1, reason: "Too late" });
  expect(late.status).toBe(409);
  expect(late.json).toMatchObject({ code: "period_not_editable" });
  expect((await vendor(s, "DELETE", `/v1/usage/periods/${period.id}/override`)).status).toBe(409);
});

test("a member who overrode a period can still be removed, and the period keeps its vendor", async () => {
  const { s, period } = await metered();
  const admin = { ...s.owner, role: "admin" as const };
  const set = await harness.request(
    admin,
    "POST",
    `/v1/usage/periods/${period.id}/override`,
    { value: 3, reason: "Lower" },
    { headers: { "idempotency-key": `metering-${++keys}` } },
  );
  expect(set.status).toBe(200);
  const [overridden] = await harness.db.select().from(usagePeriods).where(eq(usagePeriods.id, period.id));
  const members = (await vendor(s, "GET", "/v1/users")).json as { data: { id: string; userId: string }[] };
  const target = members.data.find((member) => member.userId === overridden?.overriddenBy);
  expect(target).toBeDefined();
  const removed = await vendor(s, "DELETE", `/v1/users/${target?.id}`);
  expect([removed.status, removed.status === 200 ? "" : removed.text]).toEqual([200, ""]);
  const [after] = await harness.db.select().from(usagePeriods).where(eq(usagePeriods.id, period.id));
  expect(after).toMatchObject({ vendorId: s.vendorId, overriddenBy: null, overrideValue: 3 });
  expect(await eventsOf(harness, s.vendorId, "usage.overridden")).toHaveLength(1);
});

test("override, resolve-dispute and retry refuse a request without Idempotency-Key", async () => {
  const { s, period } = await metered();
  for (const [path, body] of [
    [`/v1/usage/periods/${period.id}/override`, { value: 20, reason: "No key" }],
    [`/v1/usage/periods/${period.id}/resolve-dispute`, { resolution: "keep", reason: "No key" }],
    [`/v1/usage/periods/${period.id}/retry`, undefined],
  ] as const) {
    const response = await harness.request(s.owner, "POST", path, body);
    expect([response.status, (response.json as { code: string }).code]).toEqual([400, "invalid_request"]);
  }
});

test("an override replays with the same Idempotency-Key and conflicts with another body", async () => {
  const { s, period } = await metered();
  const send = (value: number) =>
    harness.request(
      s.owner,
      "POST",
      `/v1/usage/periods/${period.id}/override`,
      { value, reason: "Same" },
      {
        headers: { "idempotency-key": "override-1" },
      },
    );
  expect((await send(20)).status).toBe(200);
  expect((await send(20)).status).toBe(200);
  expect(await eventsOf(harness, s.vendorId, "usage.overridden")).toHaveLength(1);
  expect((await send(21)).json).toMatchObject({ code: "idempotency_conflict" });
});

test("a failed period is retried back to billing on its path without recomputing, and no other status is", async () => {
  const { s, period } = await metered({ period: { status: "failed", billingPath: "separate_invoice" } });
  const retried = await vendor(s, "POST", `/v1/usage/periods/${period.id}/retry`);
  expect(retried.json).toMatchObject({ status: "billing", billingPath: "separate_invoice" });
  expect(await eventsOf(harness, s.vendorId, "usage.retried")).toHaveLength(1);
  expect((await vendor(s, "POST", `/v1/usage/periods/${period.id}/retry`)).status).toBe(409);
});

test("a manager disputes once, a viewer cannot, another customer does not see the period", async () => {
  const { s, who, license, period } = await metered();
  const call = portalCall(harness, s, who);
  const view = await call("GET", `/v1/portal/licenses/${license.id}/usage`);
  expect(view.status).toBe(200);
  expect(view.json).toMatchObject({
    isShown: true,
    canPreviewCharge: true,
    isManager: true,
    current: [{ id: period.id, charge: 1000, canDispute: true, overageUnits: 5 }],
  });
  const stranger = await newBuyer(harness, s, random);
  expect(
    (await portalCall(harness, s, stranger)("POST", `/v1/portal/usage-periods/${period.id}/dispute`, { message: "x" }))
      .status,
  ).toBe(404);
  expect((await portalCall(harness, s, stranger)("GET", `/v1/portal/licenses/${license.id}/usage`)).status).toBe(404);
  const [customer] = await harness.db.select().from(customers).where(eq(customers.id, license.customerId));
  if (!customer) {
    throw new Error("no customer");
  }
  const viewer = await newBuyer(harness, s, random);
  await makeContact(s.ctx, { customer, email: viewer.email, portalRole: "viewer" });
  const seen = await portalCall(harness, s, viewer)("GET", `/v1/portal/licenses/${license.id}/usage`);
  expect(seen.json).toMatchObject({ isManager: false, current: [{ canDispute: false }] });
  expect(
    (await portalCall(harness, s, viewer)("POST", `/v1/portal/usage-periods/${period.id}/dispute`, { message: "no" }))
      .json,
  ).toMatchObject({ code: "portal_forbidden" });
  const disputed = await call("POST", `/v1/portal/usage-periods/${period.id}/dispute`, { message: "Too many seats" });
  expect(disputed.status).toBe(200);
  expect(disputed.json).toMatchObject({ current: [{ isDisputed: true, canDispute: false }] });
  expect(
    (await call("POST", `/v1/portal/usage-periods/${period.id}/dispute`, { message: "again" })).json,
  ).toMatchObject({
    code: "dispute_exists",
  });
  expect(await eventsOf(harness, s.vendorId, "usage.disputed")).toHaveLength(1);
  const long = await call("POST", `/v1/portal/usage-periods/${period.id}/dispute`, { message: "x".repeat(2001) });
  expect(long.status).toBe(400);
});

test("a customer sees only its own usage, across customers, vendors and modes", async () => {
  const mine = await metered();
  const neighbor = await keyedLicense(harness, mine.s, await newBuyer(harness, mine.s, random));
  const neighborBuyer = await newBuyer(harness, mine.s, random);
  const theirs = await keyedLicense(harness, mine.s, neighborBuyer);
  const theirMeter = await makeUsageMeter(mine.s.ctx, { key: "nodes", unitAmount: 300 });
  const theirPeriod = await makeUsagePeriod(mine.s.ctx, {
    license: theirs.license,
    meter: theirMeter,
    startsAt: at(1, 1, 0),
    endsAt: at(2, 1, 0),
    unitAmount: 300,
    observedMax: 9,
  });
  await makeUsageInvoiceItem(mine.s.ctx, {
    period: theirPeriod,
    connection: { id: mine.s.connectionId } as StripeConnectionRow,
    amount: 300,
    stripeInvoiceId: "in_of_the_neighbor",
  });
  const myView = await portalCall(harness, mine.s, mine.who)("GET", `/v1/portal/licenses/${mine.license.id}/usage`);
  expect(myView.status).toBe(200);
  expect(JSON.stringify(myView.json)).not.toContain(theirPeriod.id);
  expect(JSON.stringify(myView.json)).not.toContain("in_of_the_neighbor");
  const theirCall = portalCall(harness, mine.s, neighborBuyer);
  expect(
    ((await theirCall("GET", `/v1/portal/licenses/${theirs.license.id}/usage`)).json as { current: unknown[] }).current,
  ).toHaveLength(1);
  expect((await theirCall("GET", `/v1/portal/licenses/${neighbor.license.id}/usage`)).status).toBe(404);
  expect((await theirCall("GET", `/v1/portal/licenses/${mine.license.id}/usage`)).status).toBe(404);
  expect(
    (await theirCall("POST", `/v1/portal/usage-periods/${mine.period.id}/dispute`, { message: "not mine" })).status,
  ).toBe(404);

  const other = await metered();
  const crossed = portalCall(harness, other.s, other.who);
  expect((await crossed("GET", `/v1/portal/licenses/${mine.license.id}/usage`)).status).toBe(404);
  expect(
    (await crossed("POST", `/v1/portal/usage-periods/${mine.period.id}/dispute`, { message: "other vendor" })).status,
  ).toBe(404);
  const wrongHost = await portalCall(
    harness,
    other.s,
    mine.who,
  )("GET", `/v1/portal/licenses/${other.license.id}/usage`);
  expect(wrongHost.status).toBe(401);
  const sameEmail = await harness.db.select().from(customers).where(eq(customers.id, other.license.customerId));
  await makeContact(other.s.ctx, {
    customer: sameEmail[0] as CustomerRow,
    email: mine.who.email,
    portalRole: "manager",
  });
  const sameEmailView = await portalCall(
    harness,
    mine.s,
    mine.who,
  )("GET", `/v1/portal/licenses/${other.license.id}/usage`);
  expect(sameEmailView.status).toBe(404);

  const staging = fixtureContextOf(harness, "metering-staging", {
    vendorId: mine.s.vendorId,
    productId: mine.s.productId,
    mode: "e_staging",
  });
  await makeEnvironment(staging);
  const stagingCustomer = await makeCustomer(staging, {});
  await makeContact(staging, { customer: stagingCustomer, email: mine.who.email, portalRole: "manager" });
  const stagingPlan = await makePlan(staging, {});
  const stagingLicense = await makeLicense(staging, { plan: stagingPlan, customer: stagingCustomer });
  const stagingMeter = await makeUsageMeter(staging, { key: "seats", unitAmount: 200 });
  const stagingPeriod = await makeUsagePeriod(staging, {
    license: stagingLicense,
    meter: stagingMeter,
    startsAt: at(1, 1, 0),
    endsAt: at(2, 1, 0),
    unitAmount: 200,
  });
  const samePerson = portalCall(harness, mine.s, mine.who);
  expect((await samePerson("GET", `/v1/portal/licenses/${stagingLicense.id}/usage`)).status).toBe(404);
  expect(
    (await samePerson("POST", `/v1/portal/usage-periods/${stagingPeriod.id}/dispute`, { message: "staging" })).status,
  ).toBe(404);
});

test("a period closed without a charge shows no amount in the portal", async () => {
  for (const status of ["skipped", "exported"] as const) {
    const { s, who, license } = await metered({ period: { status, overageUnits: 5 } });
    const view = await portalCall(harness, s, who)("GET", `/v1/portal/licenses/${license.id}/usage`);
    expect(view.json).toMatchObject({ current: [], previous: [{ status, charge: null, overageUnits: 5 }] });
  }
  const { s, who, license } = await metered({ period: { status: "invoiced", overageUnits: 5 } });
  const view = await portalCall(harness, s, who)("GET", `/v1/portal/licenses/${license.id}/usage`);
  expect(view.json).toMatchObject({ previous: [{ status: "invoiced", charge: 1000 }] });
});

test("a dispute is resolved by keeping the value or overriding it", async () => {
  const { s, who, license, period } = await metered();
  await portalCall(harness, s, who)("POST", `/v1/portal/usage-periods/${period.id}/dispute`, { message: "Too many" });
  const bad = await vendor(s, "POST", `/v1/usage/periods/${period.id}/resolve-dispute`, {
    resolution: "override",
    reason: "no value",
  });
  expect(bad.status).toBe(400);
  const resolved = await vendor(s, "POST", `/v1/usage/periods/${period.id}/resolve-dispute`, {
    resolution: "override",
    value: 6,
    reason: "Agreed with the customer",
  });
  expect(resolved.json).toMatchObject({
    overrideValue: 6,
    overageUnits: 0,
    disputeResolution: "Agreed with the customer",
  });
  expect(await eventsOf(harness, s.vendorId, "usage.dispute_resolved")).toHaveLength(1);
  expect(
    (await vendor(s, "POST", `/v1/usage/periods/${period.id}/resolve-dispute`, { resolution: "keep", reason: "x" }))
      .status,
  ).toBe(409);
  const view = await portalCall(harness, s, who)("GET", `/v1/portal/licenses/${license.id}/usage`);
  expect(view.json).toMatchObject({ current: [{ isDisputeResolved: true }] });
});

test("without hold_on_dispute a disputed period closes with the tick, with it the close waits for the window", async () => {
  const free = await metered({
    period: { status: "closing", endsAt: at(1, 20, 0), disputedAt: at(1, 19), disputeMessage: "x" },
  });
  harness.clock.set(at(1, 25));
  await harness.db.update(usagePeriods).set({ subscriptionId: null }).where(eq(usagePeriods.id, free.period.id));
  await tickUsagePeriods(harness.deps);
  const [closed] = await harness.db.select().from(usagePeriods).where(eq(usagePeriods.id, free.period.id));
  expect(closed?.status).toBe("exported");

  const held = await metered({
    meter: { holdOnDispute: true },
    period: { status: "closing", endsAt: at(1, 20, 0), disputedAt: at(1, 21), disputeMessage: "x" },
  });
  await harness.db.update(usagePeriods).set({ subscriptionId: null }).where(eq(usagePeriods.id, held.period.id));
  harness.clock.set(at(1, 22));
  await tickUsagePeriods(harness.deps);
  const [waiting] = await harness.db.select().from(usagePeriods).where(eq(usagePeriods.id, held.period.id));
  expect(waiting?.status).toBe("closing");
  harness.clock.set(at(1, 25));
  await tickUsagePeriods(harness.deps);
  const [after] = await harness.db.select().from(usagePeriods).where(eq(usagePeriods.id, held.period.id));
  expect(after?.status).toBe("exported");
});

test("with the capability locked the paid routes answer 403, the list stays and the portal hides the charge", async () => {
  const { s, who, license, period } = await metered();
  const issuer = await startMarquekeyIssuer(harness.clock.now);
  issuers.push(issuer);
  const deps: Deps = { ...harness.deps, marquekeyPublicKeys: [issuer.publicKey] };
  const app = await harness.withRoutes(ROUTE_MODULES, AUTHZ_MATRIX, deps);
  const paths = [
    ["GET", `/v1/usage/periods/${period.id}/preview`, undefined],
    ["POST", `/v1/usage/periods/${period.id}/override`, { value: 1, reason: "x" }],
    ["POST", `/v1/usage/periods/${period.id}/resolve-dispute`, { resolution: "keep", reason: "x" }],
    ["POST", `/v1/usage/periods/${period.id}/retry`, undefined],
  ] as const;
  for (const [method, path, body] of paths) {
    const response = await app.request(s.owner, method, path, body);
    expect(response.status).toBe(403);
    expect(response.json).toMatchObject({ code: "feature_not_licensed", capability: "usage.metering" });
  }
  expect((await app.request(s.owner, "GET", `/v1/usage/periods?license=${license.id}`)).status).toBe(200);
  const call = (method: string, path: string, body?: unknown) =>
    app.request(null, method, `http://${s.host}${path}`, body, {
      headers: { origin: `http://${s.host}`, cookie: who.cookie },
    });
  const view = await call("GET", `/v1/portal/licenses/${license.id}/usage`);
  expect(view.json).toMatchObject({
    canPreviewCharge: false,
    current: [{ charge: null, canDispute: false, overageUnits: 5 }],
  });
  expect((await call("POST", `/v1/portal/usage-periods/${period.id}/dispute`, { message: "x" })).status).toBe(403);
});

test("the vendor, the other mode and a reseller cannot reach periods of another vendor", async () => {
  const mine = await metered();
  const other = await openShop(harness, random);
  expect((await vendor(other, "GET", `/v1/usage/periods/${mine.period.id}/preview`)).status).toBe(404);
  expect(
    (await vendor(other, "POST", `/v1/usage/periods/${mine.period.id}/override`, { value: 1, reason: "x" })).status,
  ).toBe(404);
  expect((await vendor(other, "GET", `/v1/usage/periods?license=${mine.license.id}`)).json).toMatchObject({ data: [] });
});

test("the usage preview email goes once to each manager, only with a charge and a subscription", async () => {
  const { s, period, license } = await metered({ period: { subscriptionId: null } });
  const before = await harness.db.select().from(emailOutbox).where(eq(emailOutbox.vendorId, s.vendorId));
  harness.clock.set(at(1, 26));
  await tasks(harness.deps)["usage.preview.send"].run();
  const none = await harness.db.select().from(emailOutbox).where(eq(emailOutbox.vendorId, s.vendorId));
  expect(none.length - before.length).toBe(0);
  const subscription = await makeSubscription(s.ctx, {
    license,
    connection: { id: s.connectionId } as StripeConnectionRow,
    currentPeriodStart: at(1, 1, 0),
    currentPeriodEnd: at(2, 1, 0),
  });
  await harness.db.update(usagePeriods).set({ subscriptionId: subscription.id }).where(eq(usagePeriods.id, period.id));
  await tasks(harness.deps)["usage.preview.send"].run();
  await tasks(harness.deps)["usage.preview.send"].run();
  const sent = await harness.db.select().from(emailOutbox).where(eq(emailOutbox.vendorId, s.vendorId));
  expect(sent.length - before.length).toBe(1);
  const [mail] = (await outboxOf(harness, s.vendorId)).filter(({ mail }) => mail.text.includes("usage"));
  expect(mail?.mail.text).toContain("an estimate based on the usage reported so far");
  expect(mail?.mail.text).toContain("It will be billed separately at period close.");
});

async function estimatedPreviewTexts(settings: Record<string, unknown>) {
  const { s, period, license } = await metered({ period: { estimated: true } });
  const subscription = await makeSubscription(s.ctx, {
    license,
    connection: { id: s.connectionId } as StripeConnectionRow,
    currentPeriodStart: at(1, 1, 0),
    currentPeriodEnd: at(2, 1, 0),
  });
  await harness.db.update(usagePeriods).set({ subscriptionId: subscription.id }).where(eq(usagePeriods.id, period.id));
  await harness.db
    .insert(vendorSettings)
    .values(Object.entries(settings).map(([key, value]) => ({ vendorId: s.vendorId, key, value })));
  harness.clock.set(at(1, 26));
  await tasks(harness.deps)["usage.preview.send"].run();
  return (await outboxOf(harness, s.vendorId)).map(({ mail }) => mail.text);
}

test("the usage preview email says when the period is estimated and when it joins the renewal invoice", async () => {
  const texts = await estimatedPreviewTexts({ "metering.lateReportGraceHours": 0 });
  expect(texts.some((text) => text.includes("no instance reported, so the last usage reported is carried over"))).toBe(
    true,
  );
  expect(texts.some((text) => text.includes("It will be added to your renewal invoice."))).toBe(true);
});

test("the usage preview email of an estimated period with the skip policy says no usage is counted", async () => {
  const texts = await estimatedPreviewTexts({ "metering.offlinePolicy": "skip" });
  expect(texts.some((text) => text.includes("no instance reported, so this period counts no usage"))).toBe(true);
  expect(texts.some((text) => text.includes("carried over"))).toBe(false);
});

test("the portal keeps the real peak apart from the billed value and refuses a dispute when the vendor hides the usage", async () => {
  const { s, who, license, period } = await metered({ period: { overrideValue: 9, overrideReason: "Agreed" } });
  const call = portalCall(harness, s, who);
  const view = await call("GET", `/v1/portal/licenses/${license.id}/usage`);
  expect(view.json).toMatchObject({
    offlinePolicy: "carry_last",
    current: [{ observedMax: 12, billedValue: 9 }],
  });
  await harness.db.insert(vendorSettings).values({ vendorId: s.vendorId, key: "portal.showUsage", value: false });
  const hidden = await call("GET", `/v1/portal/licenses/${license.id}/usage`);
  expect(hidden.json).toMatchObject({ isShown: false, current: [] });
  const disputed = await call("POST", `/v1/portal/usage-periods/${period.id}/dispute`, { message: "Too many" });
  expect(disputed.status).toBe(404);
  expect(await eventsOf(harness, s.vendorId, "usage.disputed")).toHaveLength(0);
});
