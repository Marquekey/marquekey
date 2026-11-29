import { expect } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { activations } from "@marquekey/db/activations";
import { licenses } from "@marquekey/db/licenses";
import { makeActivation } from "@marquekey/db/testing/activations.factory";
import { makeCustomer } from "@marquekey/db/testing/customers.factory";
import { createFixtureContext, type FixtureContext } from "@marquekey/db/testing/fixtures";
import { makeLicense } from "@marquekey/db/testing/licenses.factory";
import { makePlan, makePlanEntitlement, type PlanRow } from "@marquekey/db/testing/plans.factory";
import { makeProductFeature } from "@marquekey/db/testing/products.factory";
import { issuerKeys } from "@marquekey/db/trust";
import { verifyBundle } from "@marquekey/format/verify";
import { numericDate, SECONDS } from "@marquekey/platform/time";
import { type CertificatePolicy, issuerRequestFor, signIssuerCertificate } from "@marquekey/root-signing";
import { and, eq } from "drizzle-orm";
import type { Harness } from "../../infra/testing.ts";
import { instanceJkt, rootSigner, type Setup, withRoot } from "../../trust/testing/trust.fixtures.ts";
import { issuerJwk, issuerSigningKey } from "../../trust/trust.service.ts";
import type { LicenseRow } from "../licenses.documents.ts";

const GO_MODULE = fileURLToPath(new URL("../../../../../packages/sdk-go/format", import.meta.url));

export const PLAN_LIFE = 30 * SECONDS.day;
export const PLAN_GRACE = 14 * SECONDS.day;

export interface LicenseSetup extends Setup {
  ctx: FixtureContext;
  plan: PlanRow;
  license: LicenseRow;
  jkt: string;
}

let licenseSeeds = 0;

export async function withLicense(
  harness: Harness,
  input: { plan?: Partial<PlanRow>; license?: Partial<LicenseRow>; customerName?: string } = {},
): Promise<LicenseSetup> {
  const setup = await withRoot(harness);
  licenseSeeds += 1;
  const ctx = createFixtureContext(harness.sql, { seed: `licenses:${licenseSeeds}`, tenant: setup.scope });
  await makeProductFeature(ctx, { key: "reports" });
  await makeProductFeature(ctx, { key: "audit", sellable: false });
  await makeProductFeature(ctx, { key: "legacy", archivedAt: harness.clock.now() });
  const plan = await makePlan(ctx, { documentSeconds: PLAN_LIFE, graceSeconds: PLAN_GRACE, ...input.plan });
  await makePlanEntitlement(ctx, { plan });
  await makePlanEntitlement(ctx, { plan, kind: "feature", key: "audit" });
  await makePlanEntitlement(ctx, { plan, kind: "limit", key: "seats", value: 25 });
  const customer = await makeCustomer(ctx, { name: input.customerName ?? "Globex Labs" });
  const row = await makeLicense(ctx, { plan, customer, ...input.license });
  const [license] = await harness.db.select().from(licenses).where(eq(licenses.id, row.id));
  if (!license) {
    throw new Error("the license fixture was not inserted");
  }
  return { ...setup, ctx, plan, license, jkt: await instanceJkt() };
}

export async function reloadLicense(harness: Harness, id: string): Promise<LicenseRow> {
  const [license] = await harness.db.select().from(licenses).where(eq(licenses.id, id));
  if (!license) {
    throw new Error(`license ${id} not found`);
  }
  return license;
}

export async function withActivation(harness: Harness, setup: LicenseSetup) {
  const row = await makeActivation(setup.ctx, { license: setup.license, instanceJkt: setup.jkt });
  return reloadActivation(harness, row.id);
}

export async function reloadActivation(harness: Harness, id: string) {
  const [activation] = await harness.db.select().from(activations).where(eq(activations.id, id));
  if (!activation) {
    throw new Error(`activation ${id} not found`);
  }
  return activation;
}

export async function installCeiling(
  harness: Harness,
  setup: Setup,
  policy: Pick<CertificatePolicy, "features" | "limits" | "mdl">,
  lifetimeSeconds = 365 * SECONDS.day,
  kid = setup.activeKid,
) {
  harness.clock.advance(SECONDS.minute * 1000);
  const [key] = await harness.db
    .select()
    .from(issuerKeys)
    .where(and(eq(issuerKeys.productId, setup.scope.productId), eq(issuerKeys.kid, kid)));
  if (!key) {
    throw new Error(`issuer ${kid} has no key on the server`);
  }
  const jwk = issuerJwk(key);
  const signingKey = await issuerSigningKey(harness.deps, harness.db, setup.scope, key);
  const now = numericDate(harness.clock.now());
  const want = { cap: ["license.issue" as const], mac: 10, ...policy };
  const request = await issuerRequestFor({
    key: { jwk, signingKey },
    product: setup.scope.productId,
    mode: "test",
    sub: kid,
    want,
    now,
  });
  const signed = await signIssuerCertificate(await rootSigner(harness, setup), {
    product: setup.scope.productId,
    request,
    policy: want,
    now,
    lifetimeSeconds,
    graceSeconds: 0,
    newSub: () => kid,
    forceSub: true,
  });
  const installed = await harness.request(setup.owner, "POST", `/v1/issuers/${kid}/certificate`, {
    certificate: signed.token,
  });
  expect(installed.status).toBe(200);
  return signed.claims;
}

let goVerifier: string | null = null;

function goVerifierBinary(): string {
  if (goVerifier) {
    return goVerifier;
  }
  const output = join(mkdtempSync(join(tmpdir(), "marquekey-go-verify-")), "format-verify");
  const built = spawnSync("go", ["build", "-o", output, "./cmd/format-verify"], { cwd: GO_MODULE, encoding: "utf8" });
  if (built.status !== 0) {
    throw new Error(`go build failed: ${built.stderr}`);
  }
  goVerifier = output;
  return output;
}

export interface Verified {
  result: string;
  features: string[];
  limits: Record<string, number>;
  exp: number;
  graceUntil: number;
}

export async function verifyEverywhere(
  harness: Harness,
  setup: Setup,
  input: { bundle: string; jkt: string; now?: number; recentReqs?: string[] },
): Promise<Verified> {
  const now = input.now ?? numericDate(harness.clock.now());
  const options = { product: setup.scope.productId, roots: [setup.publicKey], instance: input.jkt };
  const memory = { maxIat: 0, maxIatBySub: {}, recentReqs: input.recentReqs ?? [] };
  const ts = await verifyBundle(input.bundle, { ...options, now, memory });
  const vector = {
    id: "issued",
    kind: "bundle",
    input: {
      bundle: input.bundle,
      ...options,
      now,
      state: { maxIat: 0, revocations: {}, maxIatBySub: {}, maxPubByChannelName: {}, recentReqs: memory.recentReqs },
      leafTyp: "license+jwt",
      revokedIssuers: [],
    },
  };
  const run = spawnSync(goVerifierBinary(), { input: `${JSON.stringify(vector)}\n`, encoding: "utf8" });
  const go = JSON.parse(run.stdout) as Verified & { code?: string };
  expect(go).toMatchObject({
    result: ts.state.result,
    features: [...ts.features].sort(),
    limits: ts.limits,
    exp: ts.license.exp,
    graceUntil: ts.graceUntil,
  });
  return go;
}
