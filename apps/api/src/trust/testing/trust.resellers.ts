import { licenses } from "@marquekey/db/licenses";
import { makeCustomer } from "@marquekey/db/testing/customers.factory";
import { createFixtureContext, type FixtureContext, fixtureId, seededRandom } from "@marquekey/db/testing/fixtures";
import { makeLicense } from "@marquekey/db/testing/licenses.factory";
import { makePlan, makePlanEntitlement, type PlanRow } from "@marquekey/db/testing/plans.factory";
import { makeProductHost } from "@marquekey/db/testing/products.factory";
import { makeReseller, makeResellerIssuer, type ResellerRow } from "@marquekey/db/testing/resellers.factory";
import { testOrLive } from "@marquekey/platform/modes";
import { fromNumericDate, numericDate, SECONDS } from "@marquekey/platform/time";
import {
  type CertificatePolicy,
  generateKeyPair,
  issuerRequestFor,
  type RootSigner,
  signIssuerCertificate,
} from "@marquekey/root-signing";
import { eq } from "drizzle-orm";
import type { TenantScope } from "../../infra/context.ts";
import type { Harness, TestPrincipal } from "../../infra/testing.ts";
import { resellerIssuerAad } from "../trust.service.ts";

const random = seededRandom("trust-resellers");
let resellerSeeds = 0;

export interface ResellerTenant {
  ctx: FixtureContext;
  reseller: ResellerRow;
  principal: TestPrincipal;
  host: string;
}

export async function withReseller(
  harness: Harness,
  scope: TenantScope,
  overrides: Partial<ResellerRow> = {},
): Promise<ResellerTenant> {
  resellerSeeds += 1;
  const ctx = createFixtureContext(harness.sql, {
    seed: `trust-resellers:${resellerSeeds}`,
    tenant: { ...scope, resellerId: fixtureId(random, "rsl_") },
  });
  const reseller = await makeReseller(ctx, {
    ceiling: { features: ["*"], limits: {}, mac: 50 },
    ...overrides,
  });
  const { host } = await makeProductHost(ctx, { verifiedAt: harness.clock.now() });
  return { ctx, reseller, principal: { vendorId: scope.vendorId, mode: scope.mode, resellerId: reseller.id }, host };
}

export async function certifyResellerIssuer(
  harness: Harness,
  tenant: ResellerTenant,
  input: {
    root: RootSigner;
    policy?: Partial<CertificatePolicy>;
    lifetimeSeconds?: number;
    aadKid?: string;
  },
) {
  const { ctx, reseller } = tenant;
  const scope: TenantScope = { vendorId: reseller.vendorId, productId: reseller.productId, mode: input.root.mode };
  const pair = await generateKeyPair();
  const kid = fixtureId(ctx.random, "rsli_");
  const now = numericDate(harness.clock.now());
  const policy: CertificatePolicy = {
    cap: ["license.issue", "report.sign"],
    features: ["*"],
    limits: {},
    mdl: 400 * SECONDS.day,
    mac: 50,
    ...input.policy,
  };
  const request = await issuerRequestFor({
    key: { jwk: pair.jwk, signingKey: pair.signingKey },
    product: scope.productId,
    mode: testOrLive(scope.mode),
    sub: kid,
    want: policy,
    now,
  });
  const signed = await signIssuerCertificate(input.root, {
    product: scope.productId,
    request,
    policy,
    now,
    lifetimeSeconds: input.lifetimeSeconds ?? 365 * SECONDS.day,
    graceSeconds: 0,
    newSub: () => kid,
    forceSub: true,
  });
  const privateKeyEnc = await harness.deps.secrets.seal(
    harness.db,
    { vendorId: scope.vendorId },
    pair.privateKey,
    resellerIssuerAad(scope, input.aadKid ?? kid),
  );
  return makeResellerIssuer(ctx, {
    reseller,
    kid,
    publicKey: pair.jwk.pub,
    privateKeyEnc,
    certificate: signed.token,
    cap: signed.claims.cap,
    nbf: fromNumericDate(signed.claims.nbf),
    exp: fromNumericDate(signed.claims.exp),
    status: "active",
    createdAt: harness.clock.now(),
  });
}

export async function resellerLicense(
  harness: Harness,
  tenant: ResellerTenant,
  plan: Partial<PlanRow> = {},
): Promise<typeof licenses.$inferSelect> {
  const { ctx } = tenant;
  const row = await makePlan(ctx, { documentSeconds: 30 * SECONDS.day, graceSeconds: 14 * SECONDS.day, ...plan });
  await makePlanEntitlement(ctx, { plan: row });
  await makePlanEntitlement(ctx, { plan: row, kind: "limit", key: "seats", value: 25 });
  const customer = await makeCustomer(ctx, { name: "Reseller Customer" });
  const license = await makeLicense(ctx, { plan: row, customer });
  const [inserted] = await harness.db.select().from(licenses).where(eq(licenses.id, license.id));
  if (!inserted) {
    throw new Error("the reseller license fixture was not inserted");
  }
  return inserted;
}
