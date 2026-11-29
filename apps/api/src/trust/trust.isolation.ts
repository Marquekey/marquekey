import { productModes } from "@marquekey/db/products";
import { type FixtureContext, fixtureId, generateEd25519KeyPair } from "@marquekey/db/testing/fixtures";
import { makeProduct } from "@marquekey/db/testing/products.factory";
import { makeIssuerKey, makeRoot } from "@marquekey/db/testing/trust.factory";
import { ensureTenantMember } from "@marquekey/db/testing/users.factory";
import { fixtureSealed } from "@marquekey/db/testing/values";
import { makeVendor } from "@marquekey/db/testing/vendors.factory";
import { issuerCertificates, revocationLists, revokedIssuers } from "@marquekey/db/trust";
import { testOrLive } from "@marquekey/platform/modes";
import { fromNumericDate, numericDate, SECONDS } from "@marquekey/platform/time";
import {
  type CertificatePolicy,
  encodeRootPublicKey,
  issuerPolicy,
  issuerRequestFor,
  rootSignerOf,
  signIssuerCertificate,
  signingKeyOf,
  signRevocationList,
} from "@marquekey/root-signing";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import { scopeOf, type TenantScope } from "../infra/context.ts";
import { ceilingOf } from "./trust.certificates.ts";
import { issuerKeyAad, rootAad } from "./trust.service.ts";

const FIXTURE_AT = new Date("2026-01-01T00:00:00Z");
const POLICY = issuerPolicy(400);

function keyPairOf(ctx: FixtureContext) {
  const pair = generateEd25519KeyPair(ctx.random);
  return {
    privateKey: pair.privateSeed.toString("base64url"),
    jwk: { kty: "OKP" as const, crv: "Ed25519" as const, x: pair.publicKey.toString("base64url") },
  };
}

async function sealed(ctx: FixtureContext, plaintext: string, aad: string) {
  return ctx.seal ? ctx.seal(plaintext, aad) : fixtureSealed(ctx.random);
}

async function certifiedKey(
  ctx: FixtureContext,
  scope: TenantScope,
  root: Awaited<ReturnType<typeof rootSignerOf>>,
  rootId: string,
  status: "active" | "retired",
  policy: CertificatePolicy,
) {
  const pair = keyPairOf(ctx);
  const kid = fixtureId(ctx.random, "iss_");
  await makeIssuerKey(ctx, {
    kid,
    publicKey: pair.jwk.x,
    privateKeyEnc: await sealed(ctx, pair.privateKey, issuerKeyAad(scope, kid)),
    status,
    createdAt: FIXTURE_AT,
  });
  const now = numericDate(FIXTURE_AT);
  const request = await issuerRequestFor({
    key: { jwk: pair.jwk, signingKey: await signingKeyOf(pair.jwk, pair.privateKey) },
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
    lifetimeSeconds: 365 * SECONDS.day,
    graceSeconds: 30 * SECONDS.day,
    newSub: () => kid,
    forceSub: true,
  });
  await drizzle(ctx.sql)
    .insert(issuerCertificates)
    .values({
      id: fixtureId(ctx.random, "icrt_"),
      ...scope,
      kid,
      rootId,
      token,
      nbf: fromNumericDate(claims.nbf),
      exp: fromNumericDate(claims.exp),
      ceiling: { ...ceilingOf(claims) },
      scheduled: false,
      installedAt: FIXTURE_AT,
      createdAt: FIXTURE_AT,
    });
  return kid;
}

export async function seed(ctx: FixtureContext) {
  await makeVendor(ctx);
  await ensureTenantMember(ctx.sql, { vendorId: ctx.tenant.vendorId, role: "owner" });
  await makeProduct(ctx);
  await makeProduct(ctx, { id: fixtureId(ctx.random, "prod_") });
  await seedSigner(ctx);
}

export async function seedSigner(ctx: FixtureContext, policy: CertificatePolicy = POLICY) {
  const scope = scopeOf(ctx.tenant);
  const rootPair = keyPairOf(ctx);
  const publicKey = encodeRootPublicKey(testOrLive(scope.mode), rootPair.jwk);
  const rootId = fixtureId(ctx.random, "root_");
  await makeRoot(ctx, {
    id: rootId,
    publicKey,
    privateKeyEnc: await sealed(ctx, rootPair.privateKey, rootAad(scope, rootId)),
    createdAt: FIXTURE_AT,
  });
  const root = await rootSignerOf({ publicKey, privateKey: rootPair.privateKey });
  const revokedKid = await certifiedKey(ctx, scope, root, rootId, "retired", policy);
  const activeKid = await certifiedKey(ctx, scope, root, rootId, "active", policy);
  const db = drizzle(ctx.sql);
  await db
    .update(productModes)
    .set({ rootId, activeIssuerKid: activeKid })
    .where(
      and(
        eq(productModes.vendorId, scope.vendorId),
        eq(productModes.productId, scope.productId),
        eq(productModes.mode, scope.mode),
      ),
    );
  await db.insert(revokedIssuers).values({ ...scope, rootId, kid: revokedKid, revokedAt: FIXTURE_AT });
  const now = numericDate(FIXTURE_AT);
  const list = await signRevocationList(root, {
    product: scope.productId,
    previousSeq: null,
    revoked: [{ kid: revokedKid, at: now }],
    now,
  });
  await db
    .insert(revocationLists)
    .values({ ...scope, rootId, seq: list.seq, token: list.token, createdAt: FIXTURE_AT });
}
