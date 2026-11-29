import { expect, test } from "bun:test";
import { events } from "@marquekey/db/events";
import { licenseDocuments } from "@marquekey/db/licenses";
import { productHosts } from "@marquekey/db/product-hosts";
import { productModes, products } from "@marquekey/db/products";
import { instanceSettings } from "@marquekey/db/settings";
import { makeCustomer } from "@marquekey/db/testing/customers.factory";
import { createFixtureContext, fixtureId, seededRandom } from "@marquekey/db/testing/fixtures";
import { makeLicense } from "@marquekey/db/testing/licenses.factory";
import { makePlan } from "@marquekey/db/testing/plans.factory";
import { defineMessage } from "@marquekey/i18n";
import { translate } from "@marquekey/i18n/server";
import { addDays } from "@marquekey/platform/time";
import { and, eq } from "drizzle-orm";
import { FIXED_NOW, runConcurrently, type TestPrincipal, useHarness } from "../infra/testing.ts";
import { hostServes, productSrc } from "../product-hosts/product-hosts.service.ts";
import { assertProductAccepts } from "./products.service.ts";

const random = seededRandom("products");
const harness = useHarness("products");
const vendorId = fixtureId(random, "ven_");

const owner = (extra: Partial<TestPrincipal> = {}): TestPrincipal => ({
  vendorId,
  mode: "test",
  resellerId: null,
  ...extra,
});

interface ProductView {
  id: string;
  slug: string;
  modes: { mode: string; hasRoot: boolean; wentLiveAt: string | null }[];
  archivedAt: string | null;
  srcUrl: string | null;
}

let counter = 0;
async function createProduct(principal: TestPrincipal = owner(), slug = `prod-${counter++}`) {
  const response = await harness.request(principal, "POST", "/v1/products", { slug, name: `Product ${slug}` });
  expect(response.status).toBe(201);
  return response.json as ProductView;
}

function fixtureOf(productId: string, mode: "test" | "live" = "test") {
  return createFixtureContext(harness.sql, { seed: `products:${counter++}`, tenant: { vendorId, productId, mode } });
}

test("creating a product creates its two modes, with live waiting for Go live", async () => {
  const product = await createProduct();
  expect(product.modes.map((mode) => mode.mode)).toEqual(["test", "live"]);
  expect(product.modes.every((mode) => mode.wentLiveAt === null)).toBe(true);
  const modes = await harness.db.select().from(productModes).where(eq(productModes.productId, product.id));
  expect(modes).toHaveLength(2);
  expect(product.modes.map((mode) => mode.hasRoot)).toEqual([true, false]);
  const created = await harness.db.select().from(events).where(eq(events.action, "product.created"));
  expect(created.find((event) => event.data.productId === product.id)).toMatchObject({ vendorId, mode: null });
});

test("a slug that collides with a fixed store or portal route is refused", async () => {
  for (const slug of [
    "test",
    "pay",
    "a",
    "s",
    "p",
    "store",
    "portal",
    "licenses",
    "invoices",
    "sign-in",
    "complete-account",
  ]) {
    const response = await harness.request(owner(), "POST", "/v1/products", { slug, name: "Reserved" });
    expect(response.status).toBe(400);
    expect(response.json).toMatchObject({ code: "invalid_request" });
    expect((response.json as { message: string }).message).toContain(
      "slug: this slug is reserved for the store and portal addresses",
    );
  }
  const spanish = await harness.request(
    owner(),
    "POST",
    "/v1/products",
    { slug: "pay", name: "Reserved" },
    { headers: { "accept-language": "es" } },
  );
  const reserved = defineMessage("this slug is reserved for the store and portal addresses");
  expect((spanish.json as { message: string }).message).toBe(`slug: ${translate("es", reserved)}`);
  expect(translate("es", reserved)).not.toBe(reserved.message);
  expect((await harness.request(owner(), "POST", "/v1/products", { slug: "tester", name: "Tester" })).status).toBe(201);
});

test("a repeated slug answers product_exists; a developer or a test key creates products and live mode is refused", async () => {
  await createProduct(owner(), "taken");
  const again = await harness.request(owner(), "POST", "/v1/products", { slug: "taken", name: "Again" });
  expect(again.status).toBe(409);
  expect(again.json).toMatchObject({ code: "product_exists", setting: "slug" });
  const invalid = await harness.request(owner(), "POST", "/v1/products", { slug: "ok-slug", name: "" });
  expect(invalid.json).toMatchObject({ code: "invalid_request", setting: "name" });
  const byDeveloper = await harness.request(owner({ role: "developer" }), "POST", "/v1/products", {
    slug: "by-developer",
    name: "By developer",
  });
  expect(byDeveloper.status).toBe(201);
  const byTestKey = await harness.request(
    owner({ credential: "api_key", scopes: ["products:write"] }),
    "POST",
    "/v1/products",
    { slug: "by-test-key", name: "By test key" },
  );
  expect(byTestKey.status).toBe(201);
  const inLive = await harness.request(owner({ mode: "live" }), "POST", "/v1/products", { slug: "in-live", name: "x" });
  expect(inLive.json).toMatchObject({ code: "mode_mismatch" });
  const bySales = await harness.request(owner({ role: "sales" }), "POST", "/v1/products", {
    slug: "by-sales",
    name: "x",
  });
  expect(bySales.status).toBe(403);
});

test("the live row of a new product has no root, is not live and nothing in test can change it", async () => {
  const product = await createProduct(owner(), "live-row");
  const [live] = await harness.db
    .select()
    .from(productModes)
    .where(and(eq(productModes.productId, product.id), eq(productModes.mode, "live")));
  expect(live).toMatchObject({ rootId: null, wentLiveAt: null, activeIssuerKid: null, trustMode: "simple" });
  const denied = await harness.request(owner(), "POST", `/v1/products/${product.id}/modes/live/activate`);
  expect(denied.json).toMatchObject({ code: "live_not_ready" });
});

test("the list is a page of {data, nextCursor} that hides archived products and the selector reads id and name", async () => {
  const other = { vendorId: fixtureId(random, "ven_"), mode: "test" as const, resellerId: null };
  const first = await createProduct(other, "list-a");
  await createProduct(other, "list-b");
  const third = await createProduct(other, "list-c");
  await harness.request(other, "POST", `/v1/products/${third.id}/archive`);
  const page = await harness.request(other, "GET", "/v1/products?limit=1");
  const body = page.json as { data: { id: string; name: string }[]; nextCursor: string | null };
  expect(body.data).toHaveLength(1);
  expect(body.data[0]).toMatchObject({ id: first.id, name: "Product list-a" });
  expect(body.nextCursor).not.toBeNull();
  const next = await harness.request(other, "GET", `/v1/products?limit=5&cursor=${body.nextCursor}`);
  expect((next.json as { data: { slug: string }[] }).data.map((item) => item.slug)).toEqual(["list-b"]);
  const withArchived = await harness.request(other, "GET", "/v1/products?archived=include");
  expect((withArchived.json as { data: unknown[] }).data).toHaveLength(3);
});

test("a product of another vendor answers 404 like one that does not exist", async () => {
  const product = await createProduct(owner(), "private");
  const stranger = { vendorId: fixtureId(random, "ven_"), mode: "test" as const, resellerId: null };
  const foreign = await harness.request(stranger, "GET", `/v1/products/${product.id}`);
  const ghost = await harness.request(stranger, "GET", `/v1/products/${fixtureId(random, "prod_")}`);
  expect(foreign.status).toBe(404);
  expect(foreign.json).toEqual(ghost.json);
});

test("an API key with product_ids sees only those products", async () => {
  const allowed = await createProduct(owner(), "key-allowed");
  const hidden = await createProduct(owner(), "key-hidden");
  const created = await harness.request(owner(), "POST", "/v1/api-keys", {
    name: "limited",
    scopes: ["products:read"],
    productIds: [allowed.id],
  });
  const secret = (created.json as { secret: string }).secret;
  const headers = { authorization: `Bearer ${secret}` };
  const list = await harness.request(null, "GET", "/v1/products", undefined, { headers });
  expect((list.json as { data: { id: string }[] }).data.map((item) => item.id)).toEqual([allowed.id]);
  const seen = await harness.request(null, "GET", `/v1/products/${hidden.id}`, undefined, { headers });
  expect(seen.status).toBe(404);
});

test("every change of the product is live: a developer, a CLI session of test or a test key gets catalog_requires_live", async () => {
  const product = await createProduct();
  const path = `/v1/products/${product.id}`;
  const testOnly = [
    owner({ role: "developer" }),
    owner({ credential: "cli", modeMax: "test" }),
    owner({ credential: "api_key", scopes: ["products:write"] }),
  ];
  for (const principal of testOnly) {
    for (const change of [{ name: "Renamed in test" }, { defaultLocale: "es" }, { customerNameInDocument: true }]) {
      const denied = await harness.request(principal, "PATCH", path, change);
      expect(denied.status).toBe(403);
      expect(denied.json).toMatchObject({ code: "catalog_requires_live" });
    }
  }
  const viaPatch = await harness.request(owner(), "PATCH", path, { saleMode: "self_service" });
  expect(viaPatch.status).toBe(400);
  const [untouched] = await harness.db.select().from(products).where(eq(products.id, product.id));
  expect(untouched).toMatchObject({ name: `Product ${product.slug}`, defaultLocale: "en", saleMode: "sales_led" });
  const renamed = await harness.request(owner(), "PATCH", path, { name: "Renamed by the owner" });
  expect(renamed.status).toBe(200);
  const liveKey = owner({ credential: "api_key", mode: "live", scopes: ["products:write"] });
  const byLiveKey = await harness.request(liveKey, "PATCH", path, { labelsReporting: false });
  expect(byLiveKey.status).toBe(200);
  const [row] = await harness.db.select().from(products).where(eq(products.id, product.id));
  expect(row).toMatchObject({ name: "Renamed by the owner", labelsReporting: false, customerNameInDocument: false });
});

test("sales, support and viewer read the products, their features and limits, but not hosts or metadata schemas", async () => {
  const product = await createProduct();
  for (const role of ["sales", "support", "viewer"] as const) {
    const reader = owner({ role });
    expect((await harness.request(reader, "GET", "/v1/products")).status).toBe(200);
    expect((await harness.request(reader, "GET", `/v1/products/${product.id}`)).status).toBe(200);
    expect((await harness.request(reader, "GET", `/v1/products/${product.id}/features`)).status).toBe(200);
    expect((await harness.request(reader, "GET", `/v1/products/${product.id}/limits`)).status).toBe(200);
    for (const hidden of ["hosts", "metadata-schemas", "catalog"]) {
      const denied = await harness.request(reader, "GET", `/v1/products/${product.id}/${hidden}`);
      expect(denied.status).toBe(403);
    }
    const write = await harness.request(reader, "PATCH", `/v1/products/${product.id}`, { name: "By a reader" });
    expect(write.status).toBe(403);
  }
});

test("the Go live checklist is for a session: an API key with products:read gets 403 and a CLI session reads it", async () => {
  const product = await createProduct();
  const path = `/v1/products/${product.id}/modes/live/go-live`;
  const byKey = await harness.request(owner({ credential: "api_key", scopes: ["products:read"] }), "GET", path);
  expect(byKey.status).toBe(403);
  const byCli = await harness.request(owner({ credential: "cli", modeMax: "test" }), "GET", path);
  expect(byCli.status).toBe(200);
});

test("archive and unarchive are live changes, stop new licenses and keep everything else", async () => {
  const product = await createProduct();
  const denied = await harness.request(owner({ role: "developer" }), "POST", `/v1/products/${product.id}/archive`);
  expect(denied.json).toMatchObject({ code: "catalog_requires_live" });
  const archived = await harness.request(owner(), "POST", `/v1/products/${product.id}/archive`);
  expect((archived.json as ProductView).archivedAt).not.toBeNull();
  await expect(
    assertProductAccepts(harness.db, { vendorId, productId: product.id, mode: "test" }),
  ).rejects.toMatchObject({
    code: "product_archived",
  });
  const again = await harness.request(owner(), "POST", `/v1/products/${product.id}/archive`);
  expect(again.status).toBe(200);
  const unarchived = await harness.request(owner(), "POST", `/v1/products/${product.id}/unarchive`);
  expect((unarchived.json as ProductView).archivedAt).toBeNull();
  await expect(
    assertProductAccepts(harness.db, { vendorId, productId: product.id, mode: "test" }),
  ).resolves.toMatchObject({ id: product.id });
  const events_ = (await harness.db.select().from(events).where(eq(events.vendorId, vendorId))).filter(
    (event) => event.data.productId === product.id,
  );
  expect(events_.map((event) => event.action)).toEqual(
    expect.arrayContaining(["product.archived", "product.unarchived"]),
  );
});

test("live answers live_not_ready to licenses and activations until Go live; test never does", async () => {
  const product = await createProduct();
  const scope = { vendorId, productId: product.id };
  await expect(assertProductAccepts(harness.db, { ...scope, mode: "test" })).resolves.toBeDefined();
  await expect(assertProductAccepts(harness.db, { ...scope, mode: "live" })).rejects.toMatchObject({
    code: "live_not_ready",
  });
  await harness.db
    .update(productModes)
    .set({ wentLiveAt: FIXED_NOW })
    .where(and(eq(productModes.productId, product.id), eq(productModes.mode, "live")));
  await expect(assertProductAccepts(harness.db, { ...scope, mode: "live" })).resolves.toBeDefined();
  await expect(
    assertProductAccepts(harness.db, { vendorId, productId: fixtureId(random, "prod_"), mode: "test" }),
  ).rejects.toMatchObject({ code: "unknown_product" });
});

test("Go live lists the pending items, then passes once live has a root and a plan, and is idempotent", async () => {
  const product = await createProduct();
  const path = `/v1/products/${product.id}/modes/live/activate`;
  const blocked = await harness.request(owner(), "POST", path);
  expect(blocked.status).toBe(409);
  const body = blocked.json as {
    code: string;
    items: { id: string; required: boolean; done: boolean; label: string }[];
  };
  expect(body.code).toBe("live_not_ready");
  expect(body.items.filter((item) => item.required && !item.done).map((item) => item.id)).toEqual([
    "live_plan",
    "live_root",
  ]);
  expect(body.items.find((item) => item.id === "root_backup")).toMatchObject({ required: false, done: false });
  expect(body.items.every((item) => item.label.length > 0)).toBe(true);
  const root = await harness.request(owner({ mode: "live" }), "POST", `/v1/products/${product.id}/modes/live/root`);
  expect(root.status).toBe(201);
  const partial = await harness.request(owner(), "POST", path);
  expect(
    (partial.json as { items: { id: string; done: boolean; required: boolean }[] }).items.filter(
      (item) => item.required && !item.done,
    ),
  ).toEqual([expect.objectContaining({ id: "live_plan" })]);
  await makePlan(fixtureOf(product.id, "live"));
  const done = await harness.request(owner(), "POST", path);
  expect(done.status).toBe(200);
  const live = (done.json as ProductView).modes.find((mode) => mode.mode === "live");
  expect(live?.wentLiveAt).not.toBeNull();
  expect((await harness.request(owner(), "POST", path)).status).toBe(200);
  const wentLive = await harness.db.select().from(events).where(eq(events.action, "mode.went_live"));
  expect(wentLive.filter((event) => event.data.productId === product.id)).toHaveLength(1);
  await expect(
    assertProductAccepts(harness.db, { vendorId, productId: product.id, mode: "live" }),
  ).resolves.toBeDefined();
});

test("Go live is for an owner with a dashboard session and a recent sign-in", async () => {
  const product = await createProduct();
  const path = `/v1/products/${product.id}/modes/live/activate`;
  const byAdmin = await harness.request(owner({ role: "admin" }), "POST", path);
  expect(byAdmin.status).toBe(403);
  const byCli = await harness.request(owner({ credential: "cli", modeMax: "live" }), "POST", path);
  expect(byCli.json).toMatchObject({ code: "panel_session_required" });
  const byKey = await harness.request(owner({ credential: "api_key", mode: "live" }), "POST", path);
  expect(byKey.json).toMatchObject({ code: "panel_session_required" });
  const stale = await harness.request(owner({ authenticatedAt: addDays(FIXED_NOW, -30) }), "POST", path);
  expect(stale.json).toMatchObject({ code: "reauth_required" });
});

test("src_url needs a verified host of the product and a change of host asks about documents in use", async () => {
  const product = await createProduct();
  const path = `/v1/products/${product.id}`;
  const unverified = await harness.request(owner(), "PATCH", path, { srcUrl: "https://lic.acme.example" });
  expect(unverified.status).toBe(422);
  expect(unverified.json).toMatchObject({ code: "host_not_verified", host: "lic.acme.example" });
  const ctx = fixtureOf(product.id);
  await harness.db.insert(productHosts).values({
    id: fixtureId(random, "host_"),
    vendorId,
    productId: product.id,
    mode: null,
    host: "lic.acme.example",
    source: "installer",
    verificationToken: "token",
    verifiedAt: FIXED_NOW,
  });
  const set = await harness.request(owner(), "PATCH", path, { srcUrl: "https://lic.acme.example/" });
  expect(set.status).toBe(200);
  expect((set.json as ProductView).srcUrl).toBe("https://lic.acme.example");
  const plan = await makePlan(ctx);
  const customer = await makeCustomer(ctx);
  const license = await makeLicense(ctx, { plan, customer });
  await harness.db.insert(licenseDocuments).values({
    jti: fixtureId(random, "doc_"),
    vendorId,
    productId: product.id,
    mode: "test",
    licenseId: license.id,
    kid: "iss_1",
    termsHash: "a".repeat(64),
    srcHost: "lic.acme.example",
    iat: FIXED_NOW,
    exp: addDays(FIXED_NOW, 30),
  });
  const blocked = await harness.request(owner(), "PATCH", path, { srcUrl: null });
  expect(blocked.status).toBe(409);
  expect(blocked.json).toMatchObject({ code: "host_in_use", count: 1, host: "lic.acme.example" });
  const kept = await harness.request(owner(), "PATCH", path, { srcUrl: null, keepAlias: true });
  expect(kept.status).toBe(200);
  expect((kept.json as ProductView).srcUrl).toBeNull();
  await expect(hostServes(harness.db, "lic.acme.example", FIXED_NOW)).resolves.toMatchObject({ productId: product.id });
});

test("src_url takes only addresses that the signed documents accept", async () => {
  const product = await createProduct();
  for (const srcUrl of ["http://licenses.acme.com", "https://licenses_eu.acme.com", "https://licenses.acme.com."]) {
    const rejected = await harness.request(owner(), "PATCH", `/v1/products/${product.id}`, { srcUrl });
    expect([srcUrl, rejected.status, (rejected.json as { code?: string }).code]).toEqual([
      srcUrl,
      400,
      "invalid_request",
    ]);
  }
});

test("the src of new documents falls back to the instance address when the host is not verified", async () => {
  const product = await createProduct();
  const [row] = await harness.db.select().from(products).where(eq(products.id, product.id));
  if (!row) {
    throw new Error("missing product");
  }
  const deps = harness.deps;
  await expect(productSrc(deps, row, "test")).resolves.toBe(deps.config.MARQUEKEY_PUBLIC_URL);
  await expect(productSrc(deps, { ...row, srcUrl: "https://lic.nowhere.example" }, "test")).resolves.toBe(
    deps.config.MARQUEKEY_PUBLIC_URL,
  );
  await expect(productSrc(deps, { ...row, srcUrl: "http://lic.acme.example" }, "test")).resolves.toBe(
    deps.config.MARQUEKEY_PUBLIC_URL,
  );
});

test("concurrent creations never go past the limit of products per vendor", async () => {
  const fresh = owner({ vendorId: fixtureId(random, "ven_") });
  await harness.db
    .insert(instanceSettings)
    .values({ key: "products.maxPerVendor", value: 3 })
    .onConflictDoUpdate({ target: instanceSettings.key, set: { value: 3 } });
  try {
    const results = await runConcurrently(4, (index) =>
      harness.request(fresh, "POST", "/v1/products", { slug: `race-${counter}-${index}`, name: "Race" }),
    );
    counter++;
    const statuses = results.map((result) => (result.status === "fulfilled" ? result.value.status : 0)).sort();
    expect(statuses).toEqual([201, 201, 201, 409]);
    expect(await harness.db.select().from(products).where(eq(products.vendorId, fresh.vendorId))).toHaveLength(3);
  } finally {
    await harness.db.delete(instanceSettings).where(eq(instanceSettings.key, "products.maxPerVendor"));
  }
});

test("unarchiving a product respects the limit of products per vendor", async () => {
  const fresh = owner({ vendorId: fixtureId(random, "ven_") });
  await harness.db
    .insert(instanceSettings)
    .values({ key: "products.maxPerVendor", value: 1 })
    .onConflictDoUpdate({ target: instanceSettings.key, set: { value: 1 } });
  try {
    const first = await createProduct(fresh);
    expect((await harness.request(fresh, "POST", `/v1/products/${first.id}/archive`)).status).toBe(200);
    await createProduct(fresh);
    const refused = await harness.request(fresh, "POST", `/v1/products/${first.id}/unarchive`);
    expect(refused.status).toBe(409);
    expect((refused.json as { code: string }).code).toBe("catalog_limit_reached");
    const [row] = await harness.db.select().from(products).where(eq(products.id, first.id));
    expect(row?.archivedAt).not.toBeNull();
    const again = await harness.request(fresh, "POST", `/v1/products/${first.id}/archive`);
    expect((again.json as ProductView).archivedAt).not.toBeNull();
  } finally {
    await harness.db.delete(instanceSettings).where(eq(instanceSettings.key, "products.maxPerVendor"));
  }
});
