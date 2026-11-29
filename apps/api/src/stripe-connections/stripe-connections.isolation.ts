import type { FixtureContext } from "@marquekey/db/testing/fixtures";
import { fixtureId } from "@marquekey/db/testing/fixtures";
import { seedSharedProduct } from "@marquekey/db/testing/seed-product";
import { makeStripeConnection } from "@marquekey/db/testing/stripe.factory";
import { fixtureSealed } from "@marquekey/db/testing/values";
import { fakeAccountIdOf } from "../infra/testing/stripe.fake.ts";
import { connectionSecretAad } from "./stripe-connections.service.ts";

export async function seed(base: FixtureContext) {
  const ctx = await seedSharedProduct(base);
  const { vendorId, mode } = ctx.tenant;
  const id = fixtureId(ctx.random, "stc_");
  const secretKey = `rk_${mode === "live" ? "live" : "test"}_isolation${ctx.random.bytes(12).toString("hex")}`;
  const sealed = async (value: string, part: "key" | "webhook") =>
    ctx.seal ? ctx.seal(value, connectionSecretAad({ vendorId, mode, id }, part)) : fixtureSealed(ctx.random);
  await makeStripeConnection(ctx, {
    id,
    accountId: fakeAccountIdOf(secretKey),
    secretEnc: await sealed(secretKey, "key"),
    webhookSecretEnc: await sealed(`whsec_${ctx.random.bytes(16).toString("hex")}`, "webhook"),
  });
}
