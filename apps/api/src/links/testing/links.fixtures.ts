import { expect } from "bun:test";
import { brandDomains } from "@marquekey/db/brands";
import { productHosts } from "@marquekey/db/product-hosts";
import { storeSettings } from "@marquekey/db/store-settings";
import { fixtureId, seededRandom } from "@marquekey/db/testing/fixtures";
import { and, eq } from "drizzle-orm";
import { DEFAULT_COLORS } from "../../brand/brand.palette.ts";
import type { Harness, TestPrincipal } from "../../infra/testing.ts";
import { storeProduct } from "../../prices/testing/store-pricing.fixtures.ts";

let hosts = 0;

export async function publicShop(
  harness: Harness,
  vendorId: string,
  settings: Partial<typeof storeSettings.$inferInsert> = {},
) {
  const base = await storeProduct(harness, vendorId, settings);
  const slug = ((await harness.request(base.owner, "GET", `/v1/products/${base.productId}`)).json as { slug: string })
    .slug;
  const host = `shop-${hosts++}.public.test`;
  await harness.db.insert(productHosts).values({
    id: fixtureId(seededRandom(host), "phost_"),
    vendorId,
    productId: base.productId,
    mode: "test",
    host,
    source: "txt",
    verificationToken: "token",
    verifiedAt: harness.clock.now(),
  });
  const setSwitches = (next: Partial<typeof storeSettings.$inferInsert>) =>
    harness.db
      .update(storeSettings)
      .set({ updatedAt: harness.clock.now(), ...next })
      .where(
        and(
          eq(storeSettings.vendorId, vendorId),
          eq(storeSettings.productId, base.productId),
          eq(storeSettings.mode, "test"),
        ),
      );
  return {
    ...base,
    slug,
    host,
    setSwitches,
    get: (path: string, headers: Record<string, string> = {}) =>
      harness.request(null, "GET", `http://${host}${path}`, undefined, { headers }),
    post: (path: string, body: unknown, ip?: string) =>
      harness.request(null, "POST", `http://${host}${path}`, body, ip === undefined ? {} : { ip }),
  };
}

export async function setBrandContact(
  harness: Harness,
  owner: TestPrincipal,
  fields: { supportEmail?: string; supportUrl?: string } = {},
) {
  const listed = (await harness.request(owner, "GET", "/v1/brands")).json as { data: { id: string }[] };
  let id = listed.data[0]?.id;
  if (id === undefined) {
    const created = await harness.request(owner, "POST", "/v1/brands", { name: "Acme", colors: DEFAULT_COLORS });
    expect(created.status).toBe(201);
    id = (created.json as { id: string }).id;
  }
  const patched = await harness.request(owner, "PATCH", `/v1/brands/${id}`, fields);
  expect(patched.status).toBe(200);
  return id;
}

export async function verifiedDomain(
  harness: Harness,
  owner: TestPrincipal,
  host: string,
  purpose: "store" | "portal",
) {
  const brandId = await setBrandContact(harness, owner);
  const vendorId = owner.vendorId;
  await harness.db.insert(brandDomains).values({
    id: fixtureId(seededRandom(`${host}:${purpose}`), "bdom_"),
    vendorId,
    brandId,
    host,
    purpose,
    source: "dns",
    verificationToken: `token-${host}`,
    verifiedAt: harness.clock.now(),
    status: "verified",
  });
  return {
    get: (path: string) => harness.request(null, "GET", `http://${host}${path}`),
    post: (path: string, body: unknown) => harness.request(null, "POST", `http://${host}${path}`, body),
  };
}
