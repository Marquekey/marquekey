import { makeActivation } from "@marquekey/db/testing/activations.factory";
import { makeCustomer } from "@marquekey/db/testing/customers.factory";
import { type FixtureContext, fixtureId } from "@marquekey/db/testing/fixtures";
import { makeLicense } from "@marquekey/db/testing/licenses.factory";
import { makeUsageAlertRule, makeUsageMeter } from "@marquekey/db/testing/meters.factory";
import { makePlan } from "@marquekey/db/testing/plans.factory";
import { seedSharedProduct } from "@marquekey/db/testing/seed-product";
import { makeStripeConnection } from "@marquekey/db/testing/stripe.factory";
import { makeUsageInvoiceItem, makeUsagePeriod, makeUsageReport } from "@marquekey/db/testing/usage.factory";
import { fixtureSealed } from "@marquekey/db/testing/values";
import { fakeAccountIdOf } from "../infra/testing/stripe.fake.ts";
import { connectionSecretAad } from "../stripe-connections/stripe-connections.service.ts";

export async function seed(base: FixtureContext) {
  const ctx = await seedSharedProduct(base);
  const plan = await makePlan(ctx);
  const customer = await makeCustomer(ctx);
  const license = await makeLicense(ctx, { plan, customer });
  const activation = await makeActivation(ctx, { license });
  await makeUsageReport(ctx, { activationId: activation.id });
  const meter = await makeUsageMeter(ctx, { key: "seats" });
  await makeUsageAlertRule(ctx, { key: meter.key });
  const period = await makeUsagePeriod(ctx, { license, meter });
  await makeUsagePeriod(ctx, {
    license,
    meter,
    startsAt: new Date("2025-11-01T00:00:00Z"),
    endsAt: new Date("2025-12-01T00:00:00Z"),
    status: "failed",
    closedAt: new Date("2025-12-01T01:00:00Z"),
  });
  await makeUsagePeriod(ctx, {
    license,
    meter,
    startsAt: new Date("2025-12-01T00:00:00Z"),
    endsAt: new Date("2026-01-01T00:00:00Z"),
    status: "closing",
    disputedAt: new Date("2026-01-01T01:00:00Z"),
    disputeMessage: "The reported usage looks too high",
  });
  const { vendorId, mode } = ctx.tenant;
  const id = fixtureId(ctx.random, "stc_");
  const secretKey = `rk_${mode === "live" ? "live" : "test"}_usage${ctx.random.bytes(12).toString("hex")}`;
  const sealed = async (value: string, part: "key" | "webhook") =>
    ctx.seal ? ctx.seal(value, connectionSecretAad({ vendorId, mode, id }, part)) : fixtureSealed(ctx.random);
  const connection = await makeStripeConnection(ctx, {
    id,
    accountId: fakeAccountIdOf(secretKey),
    secretEnc: await sealed(secretKey, "key"),
    webhookSecretEnc: await sealed(`whsec_${ctx.random.bytes(16).toString("hex")}`, "webhook"),
  });
  await makeUsageInvoiceItem(ctx, { period, connection });
}
