import { createHash } from "node:crypto";
import {
  makeDistributionBrand,
  makeDistributionBrandAsset,
  makeDistributionBrandVersion,
  makeDistributionIssuer,
  makeDistributionSchema,
} from "@marquekey/db/testing/distribution.factory";
import type { FixtureContext } from "@marquekey/db/testing/fixtures";
import { fixtureId } from "@marquekey/db/testing/fixtures";
import { makeProduct } from "@marquekey/db/testing/products.factory";
import { seedProduct } from "@marquekey/db/testing/seed-product";
import { testOrLive } from "@marquekey/platform/modes";
import { fromNumericDate, numericDate, SECONDS } from "@marquekey/platform/time";
import {
  distributionPolicy,
  issuerRequestFor,
  signBrandDocument,
  signIssuerCertificate,
  signingKeyOf,
} from "@marquekey/root-signing";
import { scopeOf } from "../../infra/context.ts";
import { distributionIssuerAad } from "../../trust/trust.service.ts";
import { keyPairOf, sealed, seedRoot } from "../resellers/resellers.isolation.ts";

const FIXTURE_AT = new Date("2026-01-01T00:00:00Z");
const LIFETIME_SECONDS = 3_650 * SECONDS.day;
const FAVICON = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><rect width="16" height="16"/></svg>';

export async function seed(base: FixtureContext) {
  if (base.tenant.resellerId !== null) {
    return;
  }
  const vendorCtx = await seedProduct(base);
  const ctx = { ...vendorCtx, tenant: { ...vendorCtx.tenant, productId: fixtureId(base.random, "prod_") } };
  await makeProduct(ctx);
  const scope = scopeOf(ctx.tenant);
  const root = await seedRoot(ctx, scope);
  const pair = keyPairOf(ctx);
  const kid = fixtureId(ctx.random, "dis_");
  const now = numericDate(FIXTURE_AT);
  const signingKey = await signingKeyOf(pair.jwk, pair.privateKey);
  const policy = distributionPolicy(LIFETIME_SECONDS);
  const request = await issuerRequestFor({
    key: { jwk: pair.jwk, signingKey },
    product: scope.productId,
    mode: testOrLive(scope.mode),
    sub: kid,
    want: policy,
    now,
  });
  const { token, claims } = await signIssuerCertificate(root, {
    product: scope.productId,
    request,
    policy,
    now,
    lifetimeSeconds: LIFETIME_SECONDS,
    graceSeconds: 0,
    newSub: () => kid,
    forceSub: true,
  });
  await makeDistributionIssuer(ctx, {
    kid,
    publicKey: pair.jwk.x,
    privateKeyEnc: await sealed(ctx, pair.privateKey, distributionIssuerAad(scope, kid)),
    certificate: token,
    exp: fromNumericDate(claims.exp),
    status: "active",
    createdAt: FIXTURE_AT,
  });
  await makeDistributionSchema(ctx, {
    assetSlots: { favicon: { required: false, types: ["svg"] } },
    createdAt: FIXTURE_AT,
  });
  const brand = await makeDistributionBrand(ctx, { createdAt: FIXTURE_AT });
  const bytes = Buffer.from(FAVICON);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  await makeDistributionBrandAsset(ctx, {
    distributionBrandId: brand.id,
    sha256,
    contentType: "image/svg+xml",
    bytes,
    size: bytes.length,
  });
  const content = { brand: { name: "Fixture" }, assets: { favicon: sha256 } };
  const document = await signBrandDocument(
    async (message) => new Uint8Array(await crypto.subtle.sign("Ed25519", signingKey, new Uint8Array(message))),
    {
      kid,
      product: scope.productId,
      mode: testOrLive(scope.mode),
      sub: brand.id,
      ver: 1,
      brand: content.brand,
      assets: [{ kind: "favicon", path: "favicon.svg", sha256 }],
      now,
      exp: claims.exp,
      verifyWith: pair.jwk,
    },
  );
  await makeDistributionBrandVersion(ctx, {
    distributionBrandId: brand.id,
    ...content,
    token: document.token,
    signedAt: FIXTURE_AT,
    exp: fromNumericDate(claims.exp),
    createdAt: FIXTURE_AT,
  });
}
