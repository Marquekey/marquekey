import { expect } from "bun:test";
import type { Mode } from "@marquekey/contracts/primitives";
import { fixtureId, seededRandom } from "@marquekey/db/testing/fixtures";
import { makeProduct } from "@marquekey/db/testing/products.factory";
import { makeVendor } from "@marquekey/db/testing/vendors.factory";
import { ONLINE_NBF_BACKDATE_SECONDS, thumbprint } from "@marquekey/format/sign";
import { numericDate, SECONDS } from "@marquekey/platform/time";
import { generateKeyPair, type RootFile, type RootSigner, rootSignerOf } from "@marquekey/root-signing";
import type { TenantScope } from "../../infra/context.ts";
import { fixtureContextOf } from "../../infra/testing/fixtures.ts";
import type { Harness, TestPrincipal } from "../../infra/testing.ts";
import { activeSigner, signLicenseBundle } from "../trust.sign.ts";

export interface Trust {
  productId: string;
  mode: Mode;
  root: { id: string; publicKey: string; status: string; backupDownloadedAt: string | null } | null;
  activeKid: string | null;
}

export interface IssuerView {
  kid: string;
  status: string;
  current: { id: string; exp: string; certificate: string } | null;
  next: { id: string; nbf: string } | null;
}

export interface Change {
  issuer: IssuerView;
  request: string | null;
}

const random = seededRandom("trust-documents");

export async function instanceJkt(): Promise<string> {
  const instance = await generateKeyPair();
  return thumbprint(new Uint8Array(Buffer.from(instance.jwk.pub, "base64url")));
}

export async function withProduct(harness: Harness, mode: "test" | "live" = "test") {
  const ctx = fixtureContextOf(harness, "trust", { mode });
  await makeVendor(ctx);
  await makeProduct(ctx);
  const owner: TestPrincipal = { vendorId: ctx.tenant.vendorId, mode, resellerId: null };
  const scope: TenantScope = { vendorId: ctx.tenant.vendorId, productId: ctx.tenant.productId, mode };
  return { owner, scope, path: `/v1/products/${ctx.tenant.productId}/modes/${mode}` };
}

export type Setup = Awaited<ReturnType<typeof withRoot>>;

export async function withRoot(harness: Harness, mode: "test" | "live" = "test") {
  const setup = await withProduct(harness, mode);
  const created = await harness.request(setup.owner, "POST", `${setup.path}/root`);
  expect(created.status).toBe(201);
  const trust = created.json as Trust;
  return { ...setup, trust, activeKid: trust.activeKid ?? "", publicKey: trust.root?.publicKey ?? "" };
}

export function nowSeconds(harness: Harness) {
  return numericDate(harness.clock.now());
}

export async function bundleFor(harness: Harness, scope: TenantScope, deps = harness.deps) {
  const jkt = await instanceJkt();
  const now = nowSeconds(harness);
  const signed = await deps.db.transaction(async (tx) => {
    const signer = await activeSigner(deps, tx, scope, null);
    const bundle = await signLicenseBundle(tx, signer, {
      sub: fixtureId(random, "lic_"),
      jti: fixtureId(random, "doc_"),
      cnf: { jkt },
      iat: now,
      nbf: now - ONLINE_NBF_BACKDATE_SECONDS,
      exp: now + 30 * SECONDS.day,
      grace: 14 * SECONDS.day,
      plan: fixtureId(random, "plan_"),
      cus: fixtureId(random, "cus_"),
      features: ["reports"],
      limits: {},
      src: "https://licenses.example.com",
    });
    return { kid: signer.kid, bundle };
  });
  return { ...signed, jkt, now };
}

export async function backupOf(harness: Harness, setup: Setup) {
  const response = await harness.request(setup.owner, "POST", `${setup.path}/root/backup`);
  expect(response.status).toBe(200);
  return response.json as { fileName: string; file: RootFile };
}

export async function rootSigner(harness: Harness, setup: Setup): Promise<RootSigner> {
  return rootSignerOf((await backupOf(harness, setup)).file);
}

export async function issuersOf(harness: Harness, setup: Setup) {
  const listed = await harness.request(setup.owner, "GET", `${setup.path}/issuers`);
  expect(listed.status).toBe(200);
  return (listed.json as { data: IssuerView[] }).data;
}
