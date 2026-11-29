import { invitations } from "@marquekey/db/invitations";
import { productModes } from "@marquekey/db/products";
import { type FixtureContext, fixtureId, generateEd25519KeyPair } from "@marquekey/db/testing/fixtures";
import { makePlan } from "@marquekey/db/testing/plans.factory";
import { makeProduct, makeProductHost } from "@marquekey/db/testing/products.factory";
import {
  ensureResellerMember,
  makeReseller,
  makeResellerIssuer,
  type ResellerRow,
} from "@marquekey/db/testing/resellers.factory";
import { seedProduct } from "@marquekey/db/testing/seed-product";
import { makeRoot } from "@marquekey/db/testing/trust.factory";
import { fixtureSealed } from "@marquekey/db/testing/values";
import { users } from "@marquekey/db/users";
import { testOrLive } from "@marquekey/platform/modes";
import { fromNumericDate, numericDate, SECONDS } from "@marquekey/platform/time";
import {
  encodeRootPublicKey,
  issuerRequestFor,
  type RootSigner,
  rootSignerOf,
  signIssuerCertificate,
  signingKeyOf,
} from "@marquekey/root-signing";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import { scopeOf, type TenantScope } from "../../infra/context.ts";
import { resellerIssuerAad, rootAad } from "../../trust/trust.service.ts";

const FIXTURE_AT = new Date("2026-01-01T00:00:00Z");
const MEMBER_EXAMPLE_EMAIL = "sales@partners.example";
const POLICY = {
  cap: ["license.issue" as const, "report.sign" as const],
  features: ["*"],
  limits: {},
  mdl: 30 * SECONDS.day,
  mac: 10,
};

export function keyPairOf(ctx: FixtureContext) {
  const pair = generateEd25519KeyPair(ctx.random);
  return {
    privateKey: pair.privateSeed.toString("base64url"),
    jwk: { kty: "OKP" as const, crv: "Ed25519" as const, x: pair.publicKey.toString("base64url") },
  };
}

export function sealed(ctx: FixtureContext, plaintext: string, aad: string) {
  return ctx.seal ? ctx.seal(plaintext, aad) : Promise.resolve(fixtureSealed(ctx.random));
}

export async function seedRoot(ctx: FixtureContext, scope: TenantScope) {
  const pair = keyPairOf(ctx);
  const publicKey = encodeRootPublicKey(testOrLive(scope.mode), pair.jwk);
  const rootId = fixtureId(ctx.random, "root_");
  await makeRoot(ctx, {
    id: rootId,
    publicKey,
    privateKeyEnc: await sealed(ctx, pair.privateKey, rootAad(scope, rootId)),
    createdAt: FIXTURE_AT,
  });
  await drizzle(ctx.sql)
    .update(productModes)
    .set({ rootId, trustMode: "simple" })
    .where(
      and(
        eq(productModes.vendorId, scope.vendorId),
        eq(productModes.productId, scope.productId),
        eq(productModes.mode, scope.mode),
      ),
    );
  return rootSignerOf({ publicKey, privateKey: pair.privateKey });
}

async function certifiedIssuer(ctx: FixtureContext, scope: TenantScope, root: RootSigner, reseller: ResellerRow) {
  const pair = keyPairOf(ctx);
  const kid = fixtureId(ctx.random, "rsli_");
  const now = numericDate(FIXTURE_AT);
  const request = await issuerRequestFor({
    key: { jwk: pair.jwk, signingKey: await signingKeyOf(pair.jwk, pair.privateKey) },
    product: scope.productId,
    mode: testOrLive(scope.mode),
    sub: kid,
    want: POLICY,
    now,
  });
  const { token, claims } = await signIssuerCertificate(root, {
    product: scope.productId,
    request,
    policy: POLICY,
    now,
    lifetimeSeconds: 365 * SECONDS.day,
    graceSeconds: 0,
    newSub: () => kid,
    forceSub: true,
  });
  await makeResellerIssuer(ctx, {
    reseller,
    kid,
    publicKey: pair.jwk.x,
    privateKeyEnc:
      reseller.topology === "server" ? null : await sealed(ctx, pair.privateKey, resellerIssuerAad(scope, kid)),
    certificate: token,
    cap: claims.cap,
    nbf: fromNumericDate(claims.nbf),
    exp: fromNumericDate(claims.exp),
    status: "active",
    createdAt: FIXTURE_AT,
  });
}

async function pendingIssuer(ctx: FixtureContext, scope: TenantScope, reseller: ResellerRow) {
  const pair = keyPairOf(ctx);
  const kid = fixtureId(ctx.random, "rsli_");
  await makeResellerIssuer(ctx, {
    reseller,
    kid,
    publicKey: pair.jwk.x,
    privateKeyEnc: await sealed(ctx, pair.privateKey, resellerIssuerAad(scope, kid)),
    status: "pending",
    createdAt: FIXTURE_AT,
  });
}

async function seedResellerTenant(ctx: FixtureContext, reseller: ResellerRow) {
  const scope = scopeOf(ctx.tenant);
  await pendingIssuer(ctx, scope, reseller);
  await makeProductHost(ctx, { verifiedAt: FIXTURE_AT });
  await ensureResellerMember(ctx.sql, {
    vendorId: reseller.vendorId,
    resellerId: reseller.id,
    role: "reseller_viewer",
  });
}

async function seedResellerPlan(ctx: FixtureContext, reseller: ResellerRow) {
  await makePlan(ctx, {
    kind: "reseller",
    metadata: { reseller: { topology: reseller.topology } },
    maxActivations: 10,
  });
  await drizzle(ctx.sql)
    .insert(invitations)
    .values({
      id: fixtureId(ctx.random, "inv_"),
      vendorId: reseller.vendorId,
      email: "invited@partners.example",
      role: "sales",
      resellerId: reseller.id,
      mode: reseller.mode,
      resellerRole: "reseller_sales",
      tokenHash: ctx.random.bytes(32).toString("hex"),
      expiresAt: new Date("2100-01-01T00:00:00Z"),
      createdAt: FIXTURE_AT,
    });
}

export async function seed(base: FixtureContext) {
  await drizzle(base.sql)
    .insert(users)
    .values({
      id: fixtureId(base.random, "usr_"),
      name: "Partner Sales",
      email: MEMBER_EXAMPLE_EMAIL,
      emailVerified: true,
    })
    .onConflictDoNothing();
  if (base.tenant.resellerId !== null) {
    const ctx = await seedProduct(base);
    const reseller = await makeReseller(ctx);
    await seedResellerTenant(ctx, reseller as ResellerRow);
    return;
  }
  const vendorCtx = await seedProduct(base);
  const ctx = { ...vendorCtx, tenant: { ...vendorCtx.tenant, productId: fixtureId(base.random, "prod_") } };
  await makeProduct(ctx);
  const scope = scopeOf(ctx.tenant);
  const root = await seedRoot(ctx, scope);
  const active = await makeReseller(ctx, {
    id: fixtureId(ctx.random, "rsl_"),
    ceiling: { features: ["*"], limits: {}, mac: 10 },
    createdAt: FIXTURE_AT,
  });
  await certifiedIssuer(ctx, scope, root, active);
  await pendingIssuer(ctx, scope, active);
  await ensureResellerMember(ctx.sql, { vendorId: active.vendorId, resellerId: active.id, role: "reseller_admin" });
  await seedResellerPlan(ctx, active);
  const suspended = await makeReseller(ctx, {
    id: fixtureId(ctx.random, "rsl_"),
    status: "suspended",
    ceiling: { features: ["*"], limits: {} },
    createdAt: FIXTURE_AT,
  });
  await certifiedIssuer(ctx, scope, root, suspended);
  await ensureResellerMember(ctx.sql, {
    vendorId: suspended.vendorId,
    resellerId: suspended.id,
    role: "reseller_viewer",
  });
  const server = await makeReseller(ctx, {
    id: fixtureId(ctx.random, "rsl_"),
    topology: "server",
    ceiling: { features: ["*"], limits: {} },
    createdAt: FIXTURE_AT,
  });
  await certifiedIssuer(ctx, scope, root, server);
}
