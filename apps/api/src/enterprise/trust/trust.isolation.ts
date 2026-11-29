import { distributionIssuerCertificates } from "@marquekey/db/enterprise/distribution";
import { resellerIssuerCertificates } from "@marquekey/db/enterprise/resellers";
import { makeDistributionIssuer } from "@marquekey/db/testing/distribution.factory";
import { type FixtureContext, fixtureCompositePublicKey, fixtureId } from "@marquekey/db/testing/fixtures";
import { makeProduct } from "@marquekey/db/testing/products.factory";
import { makeReseller, makeResellerIssuer, type ResellerRow } from "@marquekey/db/testing/resellers.factory";
import { makeRoot } from "@marquekey/db/testing/trust.factory";
import { ensureTenantMember } from "@marquekey/db/testing/users.factory";
import { makeVendor } from "@marquekey/db/testing/vendors.factory";
import { testOrLive } from "@marquekey/platform/modes";
import { fromNumericDate, numericDate, SECONDS } from "@marquekey/platform/time";
import { encodeRootPublicKey, reissueIssuerCertificate, rootSignerOf } from "@marquekey/root-signing";
import { drizzle } from "drizzle-orm/postgres-js";
import { scopeOf } from "../../infra/context.ts";
import { fixtureKeyPair } from "../../trust/testing/trust.keys.ts";
import { seedSigner } from "../../trust/trust.isolation.ts";
import { rootAad } from "../../trust/trust.service.ts";
import { sealed } from "../resellers/resellers.isolation.ts";

const FIXTURE_AT = new Date("2026-01-01T00:00:00Z");
const LIFETIME_SECONDS = 3_650 * SECONDS.day;

export async function seed(base: FixtureContext) {
  if (base.tenant.resellerId !== null) {
    return;
  }
  await makeVendor(base);
  await ensureTenantMember(base.sql, { vendorId: base.tenant.vendorId, role: "owner" });
  const ctx = { ...base, tenant: { ...base.tenant, productId: fixtureId(base.random, "prod_") } };
  await makeProduct(ctx);
  await seedSigner(ctx);
  const scope = scopeOf(ctx.tenant);
  const pair = await fixtureKeyPair(ctx.random);
  const rootId = fixtureId(ctx.random, "root_");
  const publicKey = encodeRootPublicKey(testOrLive(scope.mode), pair.jwk);
  await makeRoot(ctx, {
    id: rootId,
    publicKey,
    privateKeyEnc: await sealed(ctx, pair.privateKey, rootAad(scope, rootId)),
    minVersion: "2.0.0",
    createdAt: FIXTURE_AT,
  });
  const signer = await rootSignerOf({ publicKey, privateKey: pair.privateKey });
  const sideOf = (kid: string, pub: string) =>
    reissueIssuerCertificate(signer, {
      product: scope.productId,
      sub: kid,
      jwk: { kty: "AKP", alg: "mldsa65-ed25519", pub },
      policy: { cap: ["license.issue"], features: [], limits: {}, mdl: LIFETIME_SECONDS, mac: 1 },
      now: numericDate(FIXTURE_AT),
      lifetimeSeconds: LIFETIME_SECONDS,
      graceSeconds: 0,
    });
  const reseller = await makeReseller(ctx, { createdAt: FIXTURE_AT });
  const resellerIssuer = await makeResellerIssuer(ctx, { reseller: reseller as ResellerRow, createdAt: FIXTURE_AT });
  const distributionKid = fixtureId(ctx.random, "dis_");
  const distributionKey = fixtureCompositePublicKey(ctx.random);
  await makeDistributionIssuer(ctx, { kid: distributionKid, publicKey: distributionKey, createdAt: FIXTURE_AT });
  const side = { ...scope, rootId, createdAt: FIXTURE_AT };
  const db = drizzle(ctx.sql);
  const resellerSide = await sideOf(resellerIssuer.kid, resellerIssuer.publicKey);
  await db.insert(resellerIssuerCertificates).values({
    ...side,
    kid: resellerIssuer.kid,
    token: resellerSide.token,
    nbf: fromNumericDate(resellerSide.claims.nbf),
    exp: fromNumericDate(resellerSide.claims.exp),
  });
  const distributionSide = await sideOf(distributionKid, distributionKey);
  await db.insert(distributionIssuerCertificates).values({
    ...side,
    kid: distributionKid,
    token: distributionSide.token,
    exp: fromNumericDate(distributionSide.claims.exp),
  });
}
