import { makeCustomer } from "@marquekey/db/testing/customers.factory";
import type { FixtureContext } from "@marquekey/db/testing/fixtures";
import { fixtureId } from "@marquekey/db/testing/fixtures";
import { makeLicense } from "@marquekey/db/testing/licenses.factory";
import { makePlan } from "@marquekey/db/testing/plans.factory";
import {
  makePaymentProvider,
  makeProviderEvent,
  makeProviderMapping,
  makeProviderSubscription,
} from "@marquekey/db/testing/providers.factory";
import { seedSharedProduct } from "@marquekey/db/testing/seed-product";
import { fixtureSealed } from "@marquekey/db/testing/values";
import { providerSecretAad } from "./providers.service.ts";

export async function seed(base: FixtureContext) {
  const ctx = await seedSharedProduct(base);
  const { vendorId, mode } = ctx.tenant;
  const id = fixtureId(ctx.random, "ppv_");
  const sealed = async (value: string, part: "key" | "webhook") =>
    ctx.seal ? ctx.seal(value, providerSecretAad({ vendorId, mode, id }, part)) : fixtureSealed(ctx.random);
  const provider = await makePaymentProvider(ctx, {
    id,
    apiKeyEnc: await sealed(`isolation_${mode}_key_${ctx.random.bytes(8).toString("hex")}`, "key"),
    webhookSecretEnc: await sealed(`isolation_hook_${ctx.random.bytes(8).toString("hex")}`, "webhook"),
  });
  const plan = await makePlan(ctx);
  await makeProviderMapping(ctx, { provider, plan, enabled: false });
  await makeProviderEvent(ctx, {
    provider,
    result: "unmapped",
    objectRef: "transaction:txn_isolation",
    purchaseRef: `sub_${ctx.random.bytes(8).toString("hex")}`,
  });
  const customer = await makeCustomer(ctx);
  const license = await makeLicense(ctx, { plan, customer });
  await makeProviderSubscription(ctx, { provider, license, status: "canceled" });
}
