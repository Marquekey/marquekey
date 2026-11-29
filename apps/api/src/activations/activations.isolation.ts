import { makeActivation, makeOfflineRequest } from "@marquekey/db/testing/activations.factory";
import { makeCustomer } from "@marquekey/db/testing/customers.factory";
import { makeEvent } from "@marquekey/db/testing/events.factory";
import type { FixtureContext } from "@marquekey/db/testing/fixtures";
import { makeLicense, makeLicenseDocument } from "@marquekey/db/testing/licenses.factory";
import { makePlan } from "@marquekey/db/testing/plans.factory";
import { seedProduct } from "@marquekey/db/testing/seed-product";
import { seedSigner } from "../trust/trust.isolation.ts";

const DOCUMENT_EXPIRES_AT = new Date("2027-01-01T00:00:00Z");
const DEACTIVATED_AT = new Date("2025-12-31T00:00:00Z");

async function productContext(base: FixtureContext): Promise<FixtureContext> {
  if (base.tenant.resellerId !== null) {
    return seedProduct(base);
  }
  const [existing] = await base.sql<{ id: string }[]>`
    select id from products where vendor_id = ${base.tenant.vendorId} order by id limit 1`;
  return existing ? { ...base, tenant: { ...base.tenant, productId: existing.id } } : seedProduct(base);
}

export async function withSigner(ctx: FixtureContext): Promise<string> {
  const active = () => ctx.sql<{ kid: string }[]>`
    select active_issuer_kid as kid from product_modes
    where vendor_id = ${ctx.tenant.vendorId} and product_id = ${ctx.tenant.productId} and mode = ${ctx.tenant.mode}
      and active_issuer_kid is not null`;
  const [signed] = await active();
  if (signed) {
    return signed.kid;
  }
  await seedSigner(ctx);
  const [seeded] = await active();
  if (!seeded) {
    throw new Error("the signer of the activations seed was not installed");
  }
  return seeded.kid;
}

export async function seed(base: FixtureContext) {
  const ctx = await productContext(base);
  const kid = await withSigner(ctx);
  const plan = await makePlan(ctx, { maxActivations: 3 });
  const customer = await makeCustomer(ctx);
  const license = await makeLicense(ctx, { plan, customer });
  const active = await makeActivation(ctx, { license, epoch: 1, documentExpiresAt: DOCUMENT_EXPIRES_AT });
  await makeLicenseDocument(ctx, { license, kid, activationId: active.id, exp: DOCUMENT_EXPIRES_AT });
  await makeActivation(ctx, {
    license,
    status: "deactivated",
    deactivatedAt: DEACTIVATED_AT,
    documentExpiresAt: DOCUMENT_EXPIRES_AT,
  });
  await makeOfflineRequest(ctx, { result: { activationId: active.id } });
  await makeEvent(ctx, {
    action: "activation.epoch_conflict",
    actorType: "instance",
    actorId: active.instanceJkt,
    data: { activationId: active.id, licenseId: license.id, epoch: 2, storedEpoch: 1, takeover: false },
  });
}
