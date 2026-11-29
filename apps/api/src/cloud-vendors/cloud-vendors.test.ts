import { beforeAll, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { cloudPlanVersions, vendorPlanChanges } from "@marquekey/db/cloud-plans";
import { vendorSuspensions } from "@marquekey/db/cloud-vendors";
import { events } from "@marquekey/db/events";
import { notificationEvents } from "@marquekey/db/notifications";
import { instanceSettings } from "@marquekey/db/settings";
import { makeCustomer } from "@marquekey/db/testing/customers.factory";
import { createFixtureContext } from "@marquekey/db/testing/fixtures";
import { makeLicense, makeLicenseDocument } from "@marquekey/db/testing/licenses.factory";
import { makePlan } from "@marquekey/db/testing/plans.factory";
import { makeProduct } from "@marquekey/db/testing/products.factory";
import { type VendorStatus, vendors } from "@marquekey/db/vendors";
import { addDays } from "@marquekey/platform/time";
import { and, desc, eq } from "drizzle-orm";
import { sweepSubscriptions } from "../cloud-billing/cloud-billing.sweep.ts";
import { type BillingLab, openBillingLab } from "../cloud-billing/test/cloud-billing.lab.ts";
import { assertNewSaleAllowed } from "../cloud-plans/cloud-plans.checkout.ts";
import { assertNewLiveLicensesAllowed } from "../cloud-plans/cloud-plans.limits.ts";
import { refreshActiveLicenses } from "../cloud-plans/cloud-plans.snapshot.ts";
import { AppError } from "../infra/errors.ts";
import { type TestPrincipal, useHarness } from "../infra/testing.ts";
import { dunningDaysOf, leaveMoving } from "./cloud-vendors.service.ts";

const harness = useHarness("cloud_vendors");
let lab: BillingLab;
const sweepDeps = () => ({ ...lab.deps, db: harness.apiDeps.db, rowLevelSecurity: harness.apiDeps.rowLevelSecurity });
let licenseSeeds = 0;
const DAY_MS = 86_400_000;

const OPERATOR: TestPrincipal = {
  vendorId: "ven_01JB7P9K2AQ3XWZ4Y5V6T7S8R1",
  mode: "test",
  resellerId: null,
  isOperator: true,
};

beforeAll(async () => {
  lab = await openBillingLab(harness);
  await lab.insertKey();
  await lab.setPrice("starter", "month", 2900);
});

const codeOf = (response: { json: unknown }) => (response.json as { code?: string } | null)?.code;

async function statusOf(vendorId: string): Promise<VendorStatus | undefined> {
  const [row] = await harness.db.select({ status: vendors.status }).from(vendors).where(eq(vendors.id, vendorId));
  return row?.status;
}

async function setStatus(vendorId: string, status: VendorStatus) {
  await harness.db.update(vendors).set({ status }).where(eq(vendors.id, vendorId));
}

async function actionsOf(vendorId: string, action: string) {
  return harness.db
    .select()
    .from(events)
    .where(and(eq(events.vendorId, vendorId), eq(events.action, action)));
}

async function standingNotices(vendorId: string) {
  const rows = await harness.db
    .select()
    .from(notificationEvents)
    .where(and(eq(notificationEvents.vendorId, vendorId), eq(notificationEvents.type, "vendor.standing")));
  return rows.map((row) => (row.data as { state: string }).state);
}

async function failure(run: () => Promise<unknown>): Promise<AppError> {
  try {
    await run();
  } catch (error) {
    if (error instanceof AppError) {
      return error;
    }
    throw error;
  }
  throw new Error("it did not fail");
}

async function pastDueVendor(planKey = "starter") {
  const owner = await lab.vendorOn();
  const subscriptionId = await lab.subscribe(owner, planKey);
  lab.fake.setCard("declined");
  lab.fake.renew(subscriptionId);
  lab.fake.setCard("ok");
  const invoice = (lab.fake.objectOf(subscriptionId) as { latest_invoice: string }).latest_invoice;
  expect((await lab.deliver("invoice.payment_failed", lab.fake.objectOf(invoice))).status).toBe(200);
  return { owner, subscriptionId };
}

async function withActiveLiveLicenses(vendorId: string, count: number) {
  licenseSeeds += 1;
  const ctx = createFixtureContext(harness.sql, {
    seed: `cloud-vendors:${licenseSeeds}`,
    tenant: { vendorId, mode: "live" },
  });
  await makeProduct(ctx);
  const plan = await makePlan(ctx);
  const customer = await makeCustomer(ctx);
  for (let index = 0; index < count; index++) {
    const license = await makeLicense(ctx, { plan, customer });
    const iat = harness.clock.now();
    await makeLicenseDocument(ctx, { license, kid: "k1", iat, exp: addDays(iat, 400) });
  }
}

async function withDevLimit<T>(limit: number, run: () => Promise<T>): Promise<T> {
  const devPlanId = await lab.planId("dev");
  const [current] = await harness.db
    .select({ max: cloudPlanVersions.maxActiveLicenses })
    .from(cloudPlanVersions)
    .where(eq(cloudPlanVersions.planId, devPlanId));
  const setLimit = (max: number) =>
    harness.db.update(cloudPlanVersions).set({ maxActiveLicenses: max }).where(eq(cloudPlanVersions.planId, devPlanId));
  await setLimit(limit);
  try {
    return await run();
  } finally {
    await setLimit(current?.max ?? 100);
  }
}

async function setInstanceSetting(key: string, value: number) {
  await harness.db
    .insert(instanceSettings)
    .values({ key, value, updatedAt: harness.clock.now() })
    .onConflictDoUpdate({ target: instanceSettings.key, set: { value } });
}

test("day 0 of past_due warns the owner by email and banner and everything keeps working", async () => {
  const { owner } = await pastDueVendor();
  expect(await statusOf(owner.vendorId)).toBe("active");
  expect(await standingNotices(owner.vendorId)).toEqual(["past_due"]);
  const [notice] = await harness.db
    .select()
    .from(notificationEvents)
    .where(eq(notificationEvents.vendorId, owner.vendorId));
  expect(notice).toMatchObject({ severity: "warning" });
  expect(notice?.data).toMatchObject({
    readOnlyAt: addDays(harness.clock.now(), 7).toISOString(),
    cancelAt: addDays(harness.clock.now(), 14).toISOString(),
  });
  const live = { ...owner, mode: "live" as const };
  const key = await lab.client.request(live, "POST", "/v1/api-keys", { name: "CI", scopes: ["customers:read"] });
  expect(key.status).toBe(201);
});

test("after readOnlyAfterDays the configuration is read-only in live and the rest keeps working", async () => {
  const { owner } = await pastDueVendor();
  harness.clock.advance(6 * DAY_MS);
  expect(await sweepSubscriptions(sweepDeps())).toBe("swept");
  expect(await statusOf(owner.vendorId)).toBe("active");
  harness.clock.advance(DAY_MS);
  await sweepSubscriptions(sweepDeps());
  expect(await statusOf(owner.vendorId)).toBe("read_only");
  expect(await actionsOf(owner.vendorId, "vendor.read_only")).toHaveLength(1);
  expect(await standingNotices(owner.vendorId)).toEqual(["past_due", "read_only"]);

  const live = { ...owner, mode: "live" as const };
  const key = await lab.client.request(live, "POST", "/v1/api-keys", { name: "CI", scopes: ["customers:read"] });
  expect([key.status, codeOf(key)]).toEqual([409, "vendor_read_only"]);
  const invite = await lab.client.request(live, "POST", "/v1/invitations", {
    email: "dev@example.test",
    role: "developer",
  });
  expect([invite.status, codeOf(invite)]).toEqual([409, "vendor_read_only"]);
  expect(
    (await lab.client.request(owner, "POST", "/v1/api-keys", { name: "Sandbox", scopes: ["customers:read"] })).status,
  ).toBe(201);
  expect((await lab.client.request(live, "POST", "/v1/customers", { name: "Globex" })).status).toBe(201);
  const liveKey = { ...live, credential: "api_key" as const, scopes: ["customers:write"] };
  expect((await lab.client.request(liveKey, "POST", "/v1/customers", { name: "Initech" })).status).toBe(201);
  expect((await lab.client.request(live, "GET", "/v1/api-keys")).status).toBe(200);
  expect((await lab.client.request(owner, "GET", "/v1/cloud/billing")).status).toBe(200);
  expect((await lab.client.request(owner, "POST", "/v1/cloud/billing/portal")).status).toBe(200);
});

test("paying the invoice brings the vendor back at once", async () => {
  const { owner, subscriptionId } = await pastDueVendor();
  harness.clock.advance(8 * DAY_MS);
  await sweepSubscriptions(sweepDeps());
  expect(await statusOf(owner.vendorId)).toBe("read_only");
  lab.fake.setStatus(subscriptionId, "active");
  expect((await lab.deliver("customer.subscription.updated", lab.fake.objectOf(subscriptionId))).status).toBe(200);
  expect(await statusOf(owner.vendorId)).toBe("active");
  expect((await lab.subscriptionOf(owner.vendorId))?.pastDueSince).toBeNull();
  expect(await actionsOf(owner.vendorId, "vendor.reactivated")).toHaveLength(1);
  const live = { ...owner, mode: "live" as const };
  expect(
    (await lab.client.request(live, "POST", "/v1/api-keys", { name: "CI", scopes: ["customers:read"] })).status,
  ).toBe(201);
});

test("after cancelAfterDays the subscription is canceled, the vendor goes to Dev and, over its limits, is restricted", async () => {
  await withDevLimit(1, async () => {
    const { owner, subscriptionId } = await pastDueVendor();
    await withActiveLiveLicenses(owner.vendorId, 2);
    harness.clock.advance(13 * DAY_MS);
    await sweepSubscriptions(sweepDeps());
    expect(await statusOf(owner.vendorId)).toBe("read_only");
    expect((await lab.planOf(owner.vendorId))?.planId).toBe(await lab.planId("starter"));
    harness.clock.advance(DAY_MS);
    await sweepSubscriptions(sweepDeps());
    expect(lab.fake.objectOf(subscriptionId)).toMatchObject({ status: "canceled" });
    expect((await lab.planOf(owner.vendorId))?.planId).toBe(await lab.planId("dev"));
    const [change] = await harness.db
      .select()
      .from(vendorPlanChanges)
      .where(eq(vendorPlanChanges.vendorId, owner.vendorId))
      .orderBy(desc(vendorPlanChanges.at), desc(vendorPlanChanges.id))
      .limit(1);
    expect(change?.reason).toBe("dunning");
    expect(await statusOf(owner.vendorId)).toBe("restricted");
    expect(await actionsOf(owner.vendorId, "vendor.restricted")).toHaveLength(1);
    expect(await standingNotices(owner.vendorId)).toEqual(["past_due", "read_only", "restricted"]);

    const scope = { vendorId: owner.vendorId, mode: "live" };
    const blocked = await failure(() => assertNewLiveLicensesAllowed(harness.db, scope, harness.clock.now()));
    expect(blocked.code).toBe("plan_limit_reached");
    expect((await failure(() => assertNewSaleAllowed(lab.deps, scope))).code).toBe("checkout_unavailable");
    await assertNewLiveLicensesAllowed(harness.db, { ...scope, mode: "test" }, harness.clock.now());
    const live = { ...owner, mode: "live" as const };
    expect(
      (await lab.client.request(live, "POST", "/v1/api-keys", { name: "CI", scopes: ["customers:read"] })).status,
    ).toBe(201);

    await lab.subscribe(owner, "starter");
    expect(await statusOf(owner.vendorId)).toBe("active");
    await assertNewLiveLicensesAllowed(harness.db, scope, harness.clock.now());
  });
});

test("restricted ends when the snapshot falls under the limit of Dev; under it the cancel leaves the vendor active", async () => {
  const restricted = await withDevLimit(1, async () => {
    const { owner } = await pastDueVendor();
    await withActiveLiveLicenses(owner.vendorId, 2);
    harness.clock.advance(14 * DAY_MS);
    await sweepSubscriptions(sweepDeps());
    expect(await statusOf(owner.vendorId)).toBe("restricted");
    return owner;
  });
  await refreshActiveLicenses(lab.deps, restricted.vendorId);
  expect(await statusOf(restricted.vendorId)).toBe("active");
  expect((await lab.planOf(restricted.vendorId))?.overLimitSince).toBeNull();

  const { owner } = await pastDueVendor();
  harness.clock.advance(14 * DAY_MS);
  await sweepSubscriptions(sweepDeps());
  expect((await lab.planOf(owner.vendorId))?.planId).toBe(await lab.planId("dev"));
  expect(await statusOf(owner.vendorId)).toBe("active");
  expect(await actionsOf(owner.vendorId, "vendor.restricted")).toHaveLength(0);
});

test("a cancel day not after the read-only day is moved to the day after it", async () => {
  await setInstanceSetting("billing.dunning.readOnlyAfterDays", 10);
  await setInstanceSetting("billing.dunning.cancelAfterDays", 7);
  try {
    expect(await dunningDaysOf(harness.db)).toEqual({
      readOnlyAfterDays: 10,
      cancelAfterDays: 11,
      isMisconfigured: true,
    });
    const { owner, subscriptionId } = await pastDueVendor();
    harness.clock.advance(10 * DAY_MS);
    await sweepSubscriptions(sweepDeps());
    expect(await statusOf(owner.vendorId)).toBe("read_only");
    expect(lab.fake.objectOf(subscriptionId)).toMatchObject({ status: "past_due" });
    harness.clock.advance(DAY_MS);
    await sweepSubscriptions(sweepDeps());
    expect(lab.fake.objectOf(subscriptionId)).toMatchObject({ status: "canceled" });
  } finally {
    await harness.db.delete(instanceSettings).where(eq(instanceSettings.key, "billing.dunning.readOnlyAfterDays"));
    await harness.db.delete(instanceSettings).where(eq(instanceSettings.key, "billing.dunning.cancelAfterDays"));
  }
});

test("dunning, the snapshot and a payment never touch a state of higher precedence", async () => {
  const moving = await pastDueVendor();
  await setStatus(moving.owner.vendorId, "moving");
  harness.clock.advance(8 * DAY_MS);
  await sweepSubscriptions(sweepDeps());
  expect(await statusOf(moving.owner.vendorId)).toBe("moving");

  const deleting = await pastDueVendor();
  await setStatus(deleting.owner.vendorId, "deleting");
  await refreshActiveLicenses(lab.deps, deleting.owner.vendorId);
  expect(await statusOf(deleting.owner.vendorId)).toBe("deleting");
  lab.fake.setStatus(deleting.subscriptionId, "active");
  expect((await lab.deliver("invoice.paid", lab.fake.objectOf(deleting.subscriptionId))).status).toBe(200);
  expect(await statusOf(deleting.owner.vendorId)).toBe("deleting");
  expect(await actionsOf(deleting.owner.vendorId, "vendor.reactivated")).toHaveLength(0);
});

test("a suspension stops the dashboard but owner reads, API keys and checkouts; lifting it recalculates the state", async () => {
  const { owner } = await pastDueVendor();
  const path = `/v1/cloud/operator/vendors/${owner.vendorId}/suspension`;
  const badLegal = await lab.client.request(OPERATOR, "PUT", path, { reason: "legal", blockInstances: true });
  expect([badLegal.status, codeOf(badLegal)]).toEqual([400, "invalid_request"]);
  const badAbuse = await lab.client.request(OPERATOR, "PUT", path, {
    reason: "abuse",
    note: "Spam",
    blockInstances: true,
  });
  expect([badAbuse.status, codeOf(badAbuse)]).toEqual([400, "invalid_request"]);
  expect((await lab.client.request(owner, "PUT", path, { reason: "abuse" })).status).toBe(403);

  const suspended = await lab.client.request(OPERATOR, "PUT", path, { reason: "abuse", note: "Phishing" });
  expect(suspended.status).toBe(200);
  expect(suspended.json).toMatchObject({ status: "suspended", reason: "abuse", blockInstances: false });
  expect(await statusOf(owner.vendorId)).toBe("suspended");
  expect(await actionsOf(owner.vendorId, "vendor.suspended")).toHaveLength(1);
  expect((await actionsOf(owner.vendorId, "operator.action")).map((row) => row.data)).toMatchObject([
    { action: "vendor.suspend", vendorId: owner.vendorId, reason: "abuse" },
  ]);
  expect(await standingNotices(owner.vendorId)).toEqual(["past_due", "suspended"]);

  expect((await lab.client.request(owner, "GET", "/v1/customers")).status).toBe(200);
  expect((await lab.client.request(owner, "GET", "/v1/cloud/billing")).status).toBe(200);
  const write = await lab.client.request(owner, "POST", "/v1/customers", { name: "Globex" });
  expect([write.status, codeOf(write)]).toEqual([403, "vendor_suspended"]);
  const admin = await lab.client.request({ ...owner, role: "admin" }, "GET", "/v1/customers");
  expect([admin.status, codeOf(admin)]).toEqual([403, "vendor_suspended"]);
  const key = await lab.client.request(
    { ...owner, credential: "api_key", scopes: ["customers:read"] },
    "GET",
    "/v1/customers",
  );
  expect([key.status, codeOf(key)]).toEqual([403, "vendor_suspended"]);
  const scope = { vendorId: owner.vendorId, mode: "test" };
  expect((await failure(() => assertNewSaleAllowed(lab.deps, scope))).code).toBe("vendor_suspended");

  harness.clock.advance(8 * DAY_MS);
  await sweepSubscriptions(sweepDeps());
  expect(await statusOf(owner.vendorId)).toBe("suspended");

  const lifted = await lab.client.request(OPERATOR, "DELETE", path);
  expect([lifted.status, lifted.json]).toEqual([200, { vendorId: owner.vendorId, status: "read_only" }]);
  const [row] = await harness.db.select().from(vendorSuspensions).where(eq(vendorSuspensions.vendorId, owner.vendorId));
  expect(row).toBeUndefined();
  expect(await actionsOf(owner.vendorId, "vendor.unsuspended")).toHaveLength(1);
  expect((await lab.client.request(owner, "POST", "/v1/customers", { name: "Globex" })).status).toBe(201);
  const again = await lab.client.request(OPERATOR, "DELETE", path);
  expect([again.status, codeOf(again)]).toEqual([404, "not_found"]);
});

test("a vendor suspended while it moves stays suspended when the move ends", async () => {
  const owner = await lab.vendorOn();
  await harness.db
    .update(vendors)
    .set({ status: "moving", movedToUrl: "https://licenses.example.test" })
    .where(eq(vendors.id, owner.vendorId));
  const path = `/v1/cloud/operator/vendors/${owner.vendorId}/suspension`;
  expect((await lab.client.request(OPERATOR, "PUT", path, { reason: "abuse", note: "Phishing" })).status).toBe(200);
  expect(await statusOf(owner.vendorId)).toBe("moving");
  const status = await harness.db.transaction((tx) => leaveMoving(tx, owner.vendorId, harness.clock.now(), "canceled"));
  expect(status).toBe("suspended");
  expect(await statusOf(owner.vendorId)).toBe("suspended");
});

test("suspending and lifting a suspension need a recent sign-in of the operator", async () => {
  const owner = await lab.vendorOn();
  const path = `/v1/cloud/operator/vendors/${owner.vendorId}/suspension`;
  const stale = { ...OPERATOR, authenticatedAt: new Date(harness.clock.now().getTime() - 10 * 60_000) };
  const suspend = await lab.client.request(stale, "PUT", path, { reason: "abuse", note: "Phishing" });
  expect([suspend.status, codeOf(suspend)]).toEqual([403, "reauth_required"]);
  expect(await statusOf(owner.vendorId)).not.toBe("suspended");
  expect((await lab.client.request(OPERATOR, "PUT", path, { reason: "abuse", note: "Phishing" })).status).toBe(200);
  const lift = await lab.client.request(stale, "DELETE", path);
  expect([lift.status, codeOf(lift)]).toEqual([403, "reauth_required"]);
  expect(await statusOf(owner.vendorId)).toBe("suspended");
});

test("a legal suspension that blocks instances needs a note", async () => {
  const owner = await lab.vendorOn();
  const path = `/v1/cloud/operator/vendors/${owner.vendorId}/suspension`;
  const response = await lab.client.request(OPERATOR, "PUT", path, {
    reason: "legal",
    note: "Court order 42",
    blockInstances: true,
  });
  expect(response.json).toMatchObject({ status: "suspended", reason: "legal", blockInstances: true });
  const missing = await lab.client.request(
    OPERATOR,
    "PUT",
    "/v1/cloud/operator/vendors/ven_01JB7P9K2AQ3XWZ4Y5V6T7S8RZ/suspension",
    {
      reason: "abuse",
    },
  );
  expect([missing.status, codeOf(missing)]).toEqual([404, "not_found"]);
});

const TEST_HELPER = /\.(test|lab|fixtures)\.ts$/;
const TEST_HELPER_DIRECTORY = /[\\/](testing|test)[\\/]/;

test("only cloud-vendors changes the state of a vendor and only vendors changes its slug", () => {
  const root = join(import.meta.dir, "..");
  const writers: string[] = [];
  for (const entry of readdirSync(root, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith(".ts") || TEST_HELPER.test(entry.name)) {
      continue;
    }
    const path = join(entry.parentPath, entry.name);
    if (TEST_HELPER_DIRECTORY.test(path.slice(root.length))) {
      continue;
    }
    if (/\.update\(\s*vendors\s*\)/.test(readFileSync(path, "utf8"))) {
      writers.push(path.slice(root.length + 1));
    }
  }
  expect(writers.sort()).toEqual(["cloud-vendors/cloud-vendors.service.ts", "vendors/vendors.service.ts"]);
});
