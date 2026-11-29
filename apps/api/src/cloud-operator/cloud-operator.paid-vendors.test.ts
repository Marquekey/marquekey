import { beforeAll, expect, test } from "bun:test";
import { makeCustomer } from "@marquekey/db/testing/customers.factory";
import { createFixtureContext } from "@marquekey/db/testing/fixtures";
import { makeLicenseCommercial } from "@marquekey/db/testing/license-commercial.factory";
import { makeLicense } from "@marquekey/db/testing/licenses.factory";
import { makeOrder } from "@marquekey/db/testing/orders.factory";
import { makePlan } from "@marquekey/db/testing/plans.factory";
import { makeProduct } from "@marquekey/db/testing/products.factory";
import { makeStripeConnection } from "@marquekey/db/testing/stripe.factory";
import { ensureTenantMember } from "@marquekey/db/testing/users.factory";
import { type BillingLab, openBillingLab } from "../cloud-billing/test/cloud-billing.lab.ts";
import { type TestPrincipal, useHarness } from "../infra/testing.ts";

const harness = useHarness("cloud_operator_paid");
let lab: BillingLab;
const OPERATOR: TestPrincipal = {
  vendorId: "ven_01JB7P9K2AQ3XWZ4Y5V6T7S8R1",
  mode: "test",
  resellerId: null,
  role: "owner",
  isOperator: true,
};

beforeAll(async () => {
  lab = await openBillingLab(harness);
});

let seeds = 0;
async function vendorWith(mode: "live" | "test", kind: "paid" | "trial", operatorOwner = false) {
  const principal = await lab.vendorOn();
  await ensureTenantMember(harness.sql, {
    vendorId: principal.vendorId,
    role: "owner",
    isInstanceOperator: operatorOwner,
  });
  seeds += 1;
  const ctx = createFixtureContext(harness.sql, {
    seed: `paid-vendors:${seeds}`,
    tenant: { vendorId: principal.vendorId, mode },
  });
  await makeProduct(ctx);
  const plan = await makePlan(ctx, {});
  const customer = await makeCustomer(ctx);
  if (kind === "trial") {
    await makeLicense(ctx, { plan, customer, term: "trial", contractEndsAt: new Date("2030-01-01T00:00:00Z") });
    return principal;
  }
  const license = await makeLicense(ctx, { plan, customer });
  const connection = await makeStripeConnection(ctx);
  await makeOrder(ctx, { customer, connection, licenseId: license.id, status: "paid", amount: 4_900 });
  return principal;
}

test("a vendor with a paid order in live counts; one with only trials or only test licenses does not", async () => {
  const paid = await vendorWith("live", "paid");
  const trials = await vendorWith("live", "trial");
  const inTest = await vendorWith("test", "paid");
  const own = await vendorWith("live", "paid", true);
  const response = await lab.client.request(OPERATOR, "GET", "/v1/cloud/operator/paid-vendors");
  expect(response.status).toBe(200);
  const body = response.json as { count: number; data: { vendorId: string; name: string; firstPaidAt: string }[] };
  const ids = body.data.map((row) => row.vendorId);
  expect(ids).toContain(paid.vendorId);
  expect(ids).not.toContain(trials.vendorId);
  expect(ids).not.toContain(inTest.vendorId);
  expect(ids).not.toContain(own.vendorId);
  expect(body.count).toBe(body.data.length);
  const row = body.data.find((entry) => entry.vendorId === paid.vendorId);
  expect(Object.keys(row ?? {}).sort()).toEqual(["domain", "firstPaidAt", "name", "vendorId"]);
  expect(Number.isNaN(Date.parse(row?.firstPaidAt ?? ""))).toBe(false);
});

test("only the operator reads the count", async () => {
  const vendor = await lab.vendorOn();
  expect((await lab.client.request(vendor, "GET", "/v1/cloud/operator/paid-vendors")).status).toBe(403);
});

test("the first paid date is the first real payment, not the creation of the license", async () => {
  const LICENSE_AT = new Date("2026-01-05T10:00:00Z");
  const PAID_AT = new Date("2026-03-20T10:00:00Z");
  const COMMERCIAL_AT = new Date("2026-02-10T10:00:00Z");
  const origin = async () => {
    const principal = await lab.vendorOn();
    seeds += 1;
    const ctx = createFixtureContext(harness.sql, {
      seed: `paid-vendors:${seeds}`,
      tenant: { vendorId: principal.vendorId, mode: "live" },
    });
    await ensureTenantMember(harness.sql, { vendorId: principal.vendorId, role: "owner" });
    await makeProduct(ctx);
    const plan = await makePlan(ctx, {});
    const customer = await makeCustomer(ctx);
    const license = await makeLicense(ctx, { plan, customer, createdAt: LICENSE_AT });
    return { principal, ctx, license, customer };
  };
  const converted = await origin();
  const connection = await makeStripeConnection(converted.ctx);
  await makeOrder(converted.ctx, {
    customer: converted.customer,
    connection,
    licenseId: converted.license.id,
    status: "paid",
    amount: 4_900,
    paidAt: PAID_AT,
    createdAt: PAID_AT,
  });
  const manual = await origin();
  await makeLicenseCommercial(manual.ctx, {
    license: manual.license,
    channel: "sales",
    priceAmount: 80_000,
    createdAt: COMMERCIAL_AT,
  });
  const response = await lab.client.request(OPERATOR, "GET", "/v1/cloud/operator/paid-vendors");
  const rows = (response.json as { data: { vendorId: string; firstPaidAt: string }[] }).data;
  expect(rows.find((row) => row.vendorId === converted.principal.vendorId)?.firstPaidAt).toBe(PAID_AT.toISOString());
  expect(rows.find((row) => row.vendorId === manual.principal.vendorId)?.firstPaidAt).toBe(COMMERCIAL_AT.toISOString());
});
