import { resellerExchange } from "@marquekey/db/reseller-exchange";
import { makeEmissionReport } from "@marquekey/db/testing/emission-reports.factory";
import type { FixtureContext } from "@marquekey/db/testing/fixtures";
import { fixtureId } from "@marquekey/db/testing/fixtures";
import { makeProduct } from "@marquekey/db/testing/products.factory";
import { makeReseller } from "@marquekey/db/testing/resellers.factory";
import { seedProduct } from "@marquekey/db/testing/seed-product";
import { issuerPolicy, RESELLER_CAPABILITIES } from "@marquekey/root-signing";
import { drizzle } from "drizzle-orm/postgres-js";
import { scopeOf } from "../../infra/context.ts";
import { exchangeTokenAad } from "../../reseller-exchange/reseller-exchange.service.ts";
import { seedSigner } from "../../trust/trust.isolation.ts";
import { sealed } from "../resellers/resellers.isolation.ts";
import { reportPullKeyAad } from "./emission-reports.service.ts";

const PULL_KEY_FIXTURE = "fixture-reseller-server-key";
const VENDOR_URL = "https://licenses.vendor.test";
const REPORT_SIGNER_DAYS = 400;

async function seedOwnServer(base: FixtureContext, resellerId: string) {
  const ctx = { ...base, tenant: { ...base.tenant, productId: fixtureId(base.random, "prod_") } };
  await makeProduct(ctx);
  await seedSigner(ctx, { ...issuerPolicy(REPORT_SIGNER_DAYS), cap: [...RESELLER_CAPABILITIES] });
  const scope = scopeOf(ctx.tenant);
  await drizzle(ctx.sql)
    .insert(resellerExchange)
    .values({
      ...scope,
      url: VENDOR_URL,
      tokenEnc: await sealed(ctx, PULL_KEY_FIXTURE, exchangeTokenAad(scope)),
      remoteResellerId: resellerId,
    });
}

export async function seed(base: FixtureContext) {
  if (base.tenant.resellerId !== null) {
    const ctx = await seedProduct(base);
    await makeEmissionReport(ctx, { resellerId: base.tenant.resellerId });
    return;
  }
  const vendorCtx = await seedProduct(base);
  const ctx = { ...vendorCtx, tenant: { ...vendorCtx.tenant, productId: fixtureId(base.random, "prod_") } };
  await makeProduct(ctx);
  const id = fixtureId(ctx.random, "rsl_");
  const aad = reportPullKeyAad(scopeOf(ctx.tenant), id);
  const reseller = await makeReseller(ctx, {
    id,
    topology: "server",
    reportPullKeyEnc: await sealed(ctx, PULL_KEY_FIXTURE, aad),
  });
  await makeEmissionReport(ctx, { resellerId: reseller.id });
  await makeEmissionReport(ctx, { resellerId: reseller.id, status: "superseded", period: "2025-11" });
  await makeEmissionReport(ctx, {
    resellerId: reseller.id,
    status: "invalid",
    failureCode: "bad_signature",
    data: {},
  });
  await seedOwnServer(vendorCtx, reseller.id);
}
