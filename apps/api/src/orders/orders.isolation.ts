import { makeCustomer } from "@marquekey/db/testing/customers.factory";
import { type FixtureContext, fixtureId } from "@marquekey/db/testing/fixtures";
import { makeOrder } from "@marquekey/db/testing/orders.factory";
import { seedSharedProduct } from "@marquekey/db/testing/seed-product";
import { makeStoreCustomer } from "@marquekey/db/testing/store-users.factory";
import { makeStripeConnection, makeStripeCustomer } from "@marquekey/db/testing/stripe.factory";
import { fixtureSealed } from "@marquekey/db/testing/values";
import { fakeAccountIdOf } from "../infra/testing/stripe.fake.ts";
import { connectionSecretAad } from "../stripe-connections/stripe-connections.service.ts";

export async function seed(base: FixtureContext) {
  const ctx = await seedSharedProduct(base);
  const { vendorId, mode } = ctx.tenant;
  const id = fixtureId(ctx.random, "stc_");
  const secretKey = `rk_${mode === "live" ? "live" : "test"}_orders${ctx.random.bytes(12).toString("hex")}`;
  const sealed = async (value: string, part: "key" | "webhook") =>
    ctx.seal ? ctx.seal(value, connectionSecretAad({ vendorId, mode, id }, part)) : fixtureSealed(ctx.random);
  const connection = await makeStripeConnection(ctx, {
    id,
    accountId: fakeAccountIdOf(secretKey),
    secretEnc: await sealed(secretKey, "key"),
    webhookSecretEnc: await sealed(`whsec_${ctx.random.bytes(16).toString("hex")}`, "webhook"),
  });
  const customer = await makeCustomer(ctx);
  const storeCustomer = await makeStoreCustomer(ctx);
  await makeStripeCustomer(ctx, { connection, customer });
  await makeOrder(ctx, {
    customer,
    connection,
    storeCustomerId: storeCustomer.id,
    resellerId: ctx.tenant.resellerId,
  });
}
