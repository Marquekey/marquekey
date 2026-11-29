import { expect } from "bun:test";
import { emailOutbox } from "@marquekey/db/emails";
import { productHosts } from "@marquekey/db/product-hosts";
import { storeCustomers } from "@marquekey/db/store-users";
import { makeContact, makeCustomer } from "@marquekey/db/testing/customers.factory";
import { fixtureId, type SeededRandom } from "@marquekey/db/testing/fixtures";
import { createTrialClaim, createTrialRequest } from "@marquekey/format/sign";
import { numericDate } from "@marquekey/platform/time";
import { desc, eq } from "drizzle-orm";
import { newInstance } from "../../activations/testing/activations.fixtures.ts";
import { fixtureContextOf } from "../../infra/testing/fixtures.ts";
import type { Harness } from "../../infra/testing.ts";
import { storeProduct } from "../../prices/testing/store-pricing.fixtures.ts";
import { createStoreSession, storeHostOf } from "../../store-accounts/store-accounts.session.ts";

export const RETURN_URL = "https://panel.example.test/license";

let counter = 0;

export type TrialShop = Awaited<ReturnType<typeof openTrialShop>>;
export type Instance = Awaited<ReturnType<typeof newInstance>>;

export async function openTrialShop(harness: Harness, random: SeededRandom, trialsEnabled = true) {
  const vendorId = fixtureId(random, "ven_");
  const base = await storeProduct(harness, vendorId, { storeEnabled: true, trialsEnabled });
  const { owner, productId } = base;
  const trialPlan = await harness.request(owner, "POST", "/v1/plans", {
    productId,
    slug: `trial-${counter++}`,
    name: "Trial",
    termDefault: "trial",
    maxActivations: 1,
    features: ["reports", "audit"],
  });
  expect(trialPlan.status).toBe(201);
  const slug = ((await harness.request(owner, "GET", `/v1/products/${productId}`)).json as { slug: string }).slug;
  const host = `trials-${counter++}.shop.test`;
  await harness.db.insert(productHosts).values({
    id: fixtureId(random, "phost_"),
    vendorId,
    productId,
    mode: "test",
    host,
    source: "txt",
    verificationToken: "token",
    verifiedAt: harness.clock.now(),
  });
  const ctx = fixtureContextOf(harness, "trials", { vendorId, productId, mode: "test" });
  return { ...base, vendorId, slug, host, ctx, trialPlanId: (trialPlan.json as { id: string }).id };
}

export async function newBuyer(harness: Harness, shop: TrialShop, random: SeededRandom, companies = 1) {
  const email = `trial-buyer-${counter++}@example.test`;
  const [row] = await harness.db
    .insert(storeCustomers)
    .values({
      id: fixtureId(random, "scu_"),
      vendorId: shop.vendorId,
      mode: "test",
      email,
      emailVerifiedAt: harness.clock.now(),
      name: "Ada",
      locale: "en",
      createdAt: harness.clock.now(),
    })
    .returning();
  if (!row) {
    throw new Error("no store customer");
  }
  const customerIds: string[] = [];
  for (let n = 0; n < companies; n++) {
    const customer = await makeCustomer(shop.ctx, { name: `Company ${counter++}` });
    await makeContact(shop.ctx, { customer, email, portalRole: "manager" });
    customerIds.push(customer.id);
  }
  const host = await storeHostOf(harness.deps, shop.host);
  const session = await harness.db.transaction((tx) =>
    createStoreSession(harness.deps, tx, host, row.id, { ip: "203.0.113.9", userAgent: null }),
  );
  return { id: row.id, email, customerIds, cookie: `mk_store_test=${session.cookie}` };
}

export type Buyer = Awaited<ReturnType<typeof newBuyer>>;

export function keyOf(instance: Instance) {
  return { jwk: instance.key.jwk, privateKey: instance.key.signingKey };
}

export async function trialRequest(
  harness: Harness,
  shop: Pick<TrialShop, "productId">,
  instance: Instance,
  input: { returnUrl?: string; iat?: number } = {},
) {
  return createTrialRequest({
    key: keyOf(instance),
    product: shop.productId,
    epoch: 0,
    returnUrl: input.returnUrl ?? RETURN_URL,
    now: input.iat ?? numericDate(harness.clock.now()),
  });
}

export function postTrialRequest(
  harness: Harness,
  shop: Pick<TrialShop, "host">,
  body: Record<string, unknown>,
  ip = "198.51.100.8",
) {
  return harness.request(null, "POST", `http://${shop.host}/v1/instance/trial/requests`, body, { ip });
}

export function requestIdOf(url: string): string {
  return new URLSearchParams(new URL(url).hash.slice(1)).get("id") ?? "";
}

export async function keptTrialRequest(
  harness: Harness,
  shop: Pick<TrialShop, "host" | "productId">,
  instance: Instance,
  input: { returnUrl?: string; iat?: number; email?: string } = {},
) {
  const created = await createTrialRequest({
    key: keyOf(instance),
    product: shop.productId,
    epoch: 0,
    returnUrl: input.returnUrl ?? RETURN_URL,
    ...(input.email === undefined ? {} : { email: input.email }),
    now: input.iat ?? numericDate(harness.clock.now()),
  });
  const response = await postTrialRequest(harness, shop, { request: created.token, mode: "test" });
  expect(response.status).toBe(201);
  const { url } = response.json as { url: string };
  return { ...created, url, id: requestIdOf(url) };
}

export function startTrial(
  harness: Harness,
  shop: Pick<TrialShop, "host" | "slug">,
  buyer: Pick<Buyer, "cookie">,
  body: Record<string, unknown>,
  ip = "198.51.100.7",
) {
  return harness.request(null, "POST", `http://${shop.host}/v1/store/${shop.slug}/trials`, body, {
    headers: { origin: `http://${shop.host}`, cookie: buyer.cookie },
    ip,
  });
}

export async function claimTrial(
  harness: Harness,
  shop: Pick<TrialShop, "host" | "productId">,
  instance: Instance,
  nonce: string,
) {
  const { token } = await createTrialClaim({
    key: keyOf(instance),
    product: shop.productId,
    nonce,
    now: numericDate(harness.clock.now()),
  });
  return harness.request(null, "POST", `http://${shop.host}/v1/instance/trial/claim`, { claim: token });
}

export async function lastLicenseKey(harness: Harness, vendorId: string): Promise<string> {
  const rows = await harness.db
    .select()
    .from(emailOutbox)
    .where(eq(emailOutbox.vendorId, vendorId))
    .orderBy(desc(emailOutbox.createdAt), desc(emailOutbox.id));
  if (rows.length === 0) {
    throw new Error("no email was sent");
  }
  for (const row of rows) {
    const payload = await harness.deps.secrets.open(harness.db, { vendorId }, row.payloadEnc, `email_outbox:${row.id}`);
    const key = /(mk_lic_(?:test|live)_[A-Za-z0-9_-]+)/.exec(JSON.parse(payload).text)?.[1];
    if (key) {
      return key;
    }
  }
  throw new Error("the email has no license key");
}

export { newInstance };
