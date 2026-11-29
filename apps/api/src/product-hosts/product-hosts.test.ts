import { expect, test } from "bun:test";
import { events } from "@marquekey/db/events";
import { licenseDocuments } from "@marquekey/db/licenses";
import { productHosts } from "@marquekey/db/product-hosts";
import { products } from "@marquekey/db/products";
import { instanceSettings } from "@marquekey/db/settings";
import { makeCustomer } from "@marquekey/db/testing/customers.factory";
import { createFixtureContext, fixtureId, seededRandom } from "@marquekey/db/testing/fixtures";
import { makeLicense } from "@marquekey/db/testing/licenses.factory";
import { makePlan } from "@marquekey/db/testing/plans.factory";
import { addDays, addSeconds } from "@marquekey/platform/time";
import { and, eq, isNull } from "drizzle-orm";
import { startTestDns } from "../infra/dns.test-server.ts";
import { resellerShops } from "../infra/testing/reseller-shops.ts";
import { FIXED_NOW, runConcurrently, type TestPrincipal, useHarness } from "../infra/testing.ts";
import { hostServes, productSrc, recheckProductHosts } from "./product-hosts.service.ts";

const random = seededRandom("product-hosts");
const harness = useHarness("product_hosts");
const shops = resellerShops(harness);
const vendorId = fixtureId(random, "ven_");

const ZONES = ["hosts-a.test", "hosts-b.test", "hosts-c.test", "hosts-d.test", "hosts-e.test", "hosts-f.test"];
const dns = await startTestDns();
dns.network.roots = ["11.0.4.1"];
await dns.serve("11.0.4.1", {
  "": [
    { name: "test", type: "NS", data: "ns.nic.test" },
    { name: "ns.nic.test", type: "A", data: "11.0.4.2" },
  ],
});
await dns.serve("11.0.4.2", {
  test: ZONES.flatMap((zone) => [
    { name: zone, type: "NS" as const, data: `ns1.${zone}` },
    { name: `ns1.${zone}`, type: "A" as const, data: "11.0.4.3" },
  ]),
});
await dns.serve(
  "11.0.4.3",
  Object.fromEntries(
    ZONES.map((zone) => [
      zone,
      [
        { name: zone, type: "NS" as const, data: `ns1.${zone}` },
        { name: `ns1.${zone}`, type: "A" as const, data: "11.0.4.3" },
      ],
    ]),
  ),
);

const owner = (extra: Partial<TestPrincipal> = {}): TestPrincipal => ({
  vendorId,
  mode: "test",
  resellerId: null,
  ...extra,
});

interface HostView {
  id: string;
  host: string;
  status: string;
  source: string;
  aliasUntil: string | null;
  verificationRecord: { name: string; value: string } | null;
}

let counter = 0;
async function newProduct(principal: TestPrincipal = owner()) {
  const response = await harness.request(principal, "POST", "/v1/products", {
    slug: `hosts-${counter++}`,
    name: "Hosts product",
  });
  return (response.json as { id: string }).id;
}

async function addHost(productId: string, host: string, extra: Record<string, unknown> = {}) {
  harness.deps.dns = dns.network;
  return harness.request(owner(), "POST", `/v1/products/${productId}/hosts`, { host, ...extra });
}

const zoneOf = (host: string) => host.split(".").slice(-2).join(".");

async function verify(host: HostView) {
  if (host.verificationRecord) {
    dns
      .records("11.0.4.3", zoneOf(host.host))
      .push({ name: host.verificationRecord.name, type: "TXT", data: host.verificationRecord.value });
  }
  return harness.request(owner(), "POST", `/v1/product-hosts/${host.id}/check`);
}

async function signDocument(productId: string, srcHost: string, exp: Date) {
  const ctx = createFixtureContext(harness.sql, {
    seed: `hosts:${counter++}`,
    tenant: { vendorId, productId, mode: "test" },
  });
  const license = await makeLicense(ctx, { plan: await makePlan(ctx), customer: await makeCustomer(ctx) });
  await harness.db.insert(licenseDocuments).values({
    jti: fixtureId(random, "doc_"),
    vendorId,
    productId,
    mode: "test",
    licenseId: license.id,
    kid: "iss_1",
    termsHash: "b".repeat(64),
    srcHost,
    iat: FIXED_NOW,
    exp,
  });
}

test("a host is verified by a TXT record at _marquekey.<host>, and until then it is not accepted as src", async () => {
  const productId = await newProduct();
  const created = await addHost(productId, "Hosts-A.test.");
  expect(created.status).toBe(201);
  const host = created.json as HostView;
  expect(host).toMatchObject({ host: "hosts-a.test", status: "pending", source: "txt" });
  expect(host.verificationRecord?.name).toBe("_marquekey.hosts-a.test");
  const early = await harness.request(owner(), "PATCH", `/v1/products/${productId}`, {
    srcUrl: "https://hosts-a.test",
  });
  expect(early.status).toBe(422);
  expect(early.json).toMatchObject({ code: "host_not_verified" });
  await expect(hostServes(harness.db, "hosts-a.test", FIXED_NOW)).resolves.toBeNull();
  const pending = await harness.request(owner(), "POST", `/v1/product-hosts/${host.id}/check`);
  expect(pending.json).toMatchObject({ host: { status: "pending" }, check: { verified: false } });
  const verified = await verify(host);
  expect(verified.json).toMatchObject({ host: { status: "verified" }, check: { verified: true } });
  const accepted = await harness.request(owner(), "PATCH", `/v1/products/${productId}`, {
    srcUrl: "https://hosts-a.test",
  });
  expect(accepted.status).toBe(200);
  await expect(hostServes(harness.db, "hosts-a.test", FIXED_NOW)).resolves.toMatchObject({ productId });
  const [row] = await harness.db.select().from(productHosts).where(eq(productHosts.id, host.id));
  if (!row) {
    throw new Error("missing host");
  }
  await expect(productSrc(harness.deps, { ...(await productRow(productId)) }, "test")).resolves.toBe(
    "https://hosts-a.test",
  );
  expect(row.verifiedAt).not.toBeNull();
});

async function productRow(productId: string) {
  const [row] = await harness.db.select().from(products).where(eq(products.id, productId));
  if (!row) {
    throw new Error("missing product");
  }
  return row;
}

test("a host declared with --host in installer.hosts is verified at once, without a TXT record", async () => {
  await harness.db
    .insert(instanceSettings)
    .values({ key: "installer.hosts", value: ["declared.hosts-b.test"] })
    .onConflictDoUpdate({ target: instanceSettings.key, set: { value: ["declared.hosts-b.test"] } });
  const productId = await newProduct();
  const created = await addHost(productId, "declared.hosts-b.test");
  expect(created.json).toMatchObject({ source: "installer", status: "verified", verificationRecord: null });
  const src = await harness.request(owner(), "PATCH", `/v1/products/${productId}`, {
    srcUrl: "https://declared.hosts-b.test",
  });
  expect(src.status).toBe(200);
  const other = await addHost(productId, "other.hosts-b.test");
  expect(other.json).toMatchObject({ source: "txt", status: "pending" });
  const checked = await harness.request(owner(), "POST", `/v1/product-hosts/${(created.json as HostView).id}/check`);
  expect(checked.json).toMatchObject({ check: { verified: true } });
});

test("an unverified host blocks nobody: the first account to verify it keeps it and the other gets host_taken", async () => {
  const productId = await newProduct();
  const first = (await addHost(productId, "shared.hosts-c.test")).json as HostView;
  const stranger = { vendorId: fixtureId(random, "ven_"), mode: "test" as const, resellerId: null };
  const strangerProduct = await newProduct(stranger);
  harness.deps.dns = dns.network;
  const second = await harness.request(stranger, "POST", `/v1/products/${strangerProduct}/hosts`, {
    host: "shared.hosts-c.test",
  });
  expect(second.status).toBe(201);
  const secondHost = second.json as HostView;
  const record = dns.records("11.0.4.3", "hosts-c.test");
  record.push({
    name: "_marquekey.shared.hosts-c.test",
    type: "TXT",
    data: secondHost.verificationRecord?.value ?? "",
  });
  record.push({ name: "_marquekey.shared.hosts-c.test", type: "TXT", data: first.verificationRecord?.value ?? "" });
  const mine = await harness.request(owner(), "POST", `/v1/product-hosts/${first.id}/check`);
  expect(mine.json).toMatchObject({ host: { status: "verified" } });
  const theirs = await harness.request(stranger, "POST", `/v1/product-hosts/${secondHost.id}/check`);
  expect(theirs.status).toBe(409);
  expect(theirs.json).toMatchObject({ code: "host_taken" });
  const again = await addHost(productId, "shared.hosts-c.test");
  expect(again.json).toMatchObject({ code: "host_taken" });
  const ownHost = new URL(harness.deps.config.MARQUEKEY_PUBLIC_URL).hostname;
  expect((await addHost(productId, ownHost)).status).toBe(400);
  expect((await addHost(productId, "not a host")).status).toBe(400);
});

test("pending hosts expire after the configured days and a host of both modes or an external one is handled by hostServes", async () => {
  const productId = await newProduct();
  const pending = (await addHost(productId, "stale.hosts-d.test")).json as HostView;
  harness.clock.set(addDays(FIXED_NOW, 8));
  const result = await recheckProductHosts(harness.deps);
  expect(result.expired).toBeGreaterThan(0);
  expect(await harness.db.select().from(productHosts).where(eq(productHosts.id, pending.id))).toEqual([]);
  harness.clock.set(FIXED_NOW);
  await harness.db.insert(productHosts).values({
    id: fixtureId(random, "host_"),
    vendorId,
    productId,
    mode: "live",
    host: "external.hosts-d.test",
    source: "external",
    verificationToken: "t",
    verifiedAt: FIXED_NOW,
  });
  await expect(hostServes(harness.db, "external.hosts-d.test", FIXED_NOW)).resolves.toBeNull();
  await harness.db.insert(productHosts).values({
    id: fixtureId(random, "host_"),
    vendorId,
    productId,
    mode: "live",
    host: "live-only.hosts-d.test",
    source: "installer",
    verificationToken: "t",
    verifiedAt: FIXED_NOW,
  });
  await expect(hostServes(harness.db, "live-only.hosts-d.test", FIXED_NOW, "test")).resolves.toBeNull();
  await expect(hostServes(harness.db, "live-only.hosts-d.test", FIXED_NOW, "live")).resolves.not.toBeNull();
});

test("a developer manages hosts of test mode; hosts of both modes or live need a live credential", async () => {
  const productId = await newProduct();
  const developer = owner({ role: "developer" });
  harness.deps.dns = dns.network;
  const forTest = await harness.request(developer, "POST", `/v1/products/${productId}/hosts`, {
    host: "dev-test.hosts-d.test",
    mode: "test",
  });
  expect(forTest.status).toBe(201);
  const forBoth = await harness.request(developer, "POST", `/v1/products/${productId}/hosts`, {
    host: "dev-both.hosts-d.test",
  });
  expect(forBoth.status).toBe(403);
  expect(forBoth.json).toMatchObject({ code: "catalog_requires_live" });
  const byTestKey = await harness.request(
    owner({ credential: "api_key", scopes: ["products:write"] }),
    "POST",
    `/v1/products/${productId}/hosts`,
    { host: "key-live.hosts-d.test", mode: "live" },
  );
  expect(byTestKey.json).toMatchObject({ code: "catalog_requires_live" });
  const forLive = await harness.request(owner(), "POST", `/v1/products/${productId}/hosts`, {
    host: "owner-live.hosts-d.test",
  });
  expect(forLive.status).toBe(201);
  const liveHostId = (forLive.json as HostView).id;
  const removal = await harness.request(developer, "DELETE", `/v1/product-hosts/${liveHostId}`);
  expect(removal.json).toMatchObject({ code: "catalog_requires_live" });
  const removalOfTest = await harness.request(
    developer,
    "DELETE",
    `/v1/product-hosts/${(forTest.json as HostView).id}`,
  );
  expect(removalOfTest.status).toBe(200);
});

test("removing a host with documents in use answers host_in_use; as an alias it keeps serving until they expire", async () => {
  const productId = await newProduct();
  const created = await addHost(productId, "alias.hosts-e.test");
  const host = created.json as HostView;
  await verify(host);
  await harness.request(owner(), "PATCH", `/v1/products/${productId}`, { srcUrl: "https://alias.hosts-e.test" });
  const asSrc = await harness.request(owner(), "DELETE", `/v1/product-hosts/${host.id}`);
  expect(asSrc.status).toBe(409);
  expect(asSrc.json).toMatchObject({ code: "host_in_use", isSrc: true });
  await harness.request(owner(), "PATCH", `/v1/products/${productId}`, { srcUrl: null });
  const expiry = addDays(FIXED_NOW, 10);
  await signDocument(productId, "alias.hosts-e.test", expiry);
  await signDocument(productId, "alias.hosts-e.test", addDays(FIXED_NOW, 3));
  const blocked = await harness.request(owner(), "DELETE", `/v1/product-hosts/${host.id}`);
  expect(blocked.status).toBe(409);
  expect(blocked.json).toMatchObject({ code: "host_in_use", count: 2, host: "alias.hosts-e.test" });
  await expect(hostServes(harness.db, "alias.hosts-e.test", FIXED_NOW)).resolves.not.toBeNull();
  const kept = await harness.request(owner(), "DELETE", `/v1/product-hosts/${host.id}?keepAlias=true`);
  expect(kept.status).toBe(200);
  const [row] = await harness.db.select().from(productHosts).where(eq(productHosts.id, host.id));
  expect(row?.verifiedAt).toBeNull();
  expect(row?.aliasUntil?.getTime()).toBeGreaterThan(expiry.getTime());
  await expect(hostServes(harness.db, "alias.hosts-e.test", FIXED_NOW)).resolves.toMatchObject({ productId });
  const stillThere = await harness.request(owner(), "GET", `/v1/products/${productId}/hosts`);
  expect((stillThere.json as { data: HostView[] }).data[0]).toMatchObject({ status: "alias" });
  const oldHostAsSrc = await harness.request(owner(), "PATCH", `/v1/products/${productId}`, {
    srcUrl: "https://alias.hosts-e.test",
  });
  expect(oldHostAsSrc.json).toMatchObject({ code: "host_not_verified" });
  harness.clock.set(addSeconds(row?.aliasUntil ?? FIXED_NOW, 1));
  await expect(hostServes(harness.db, "alias.hosts-e.test", harness.clock.now())).resolves.toBeNull();
  await recheckProductHosts(harness.deps);
  expect(await harness.db.select().from(productHosts).where(eq(productHosts.id, host.id))).toEqual([]);
  const removed = await harness.db.select().from(events).where(eq(events.action, "host.removed"));
  expect(removed.length).toBeGreaterThan(0);
});

test("a host that loses its TXT record keeps serving as an alias, stops being the src and warns through an event", async () => {
  const productId = await newProduct();
  const created = await addHost(productId, "lost.hosts-f.test");
  const host = created.json as HostView;
  const record = dns.records("11.0.4.3", zoneOf(host.host));
  await verify(host);
  await harness.request(owner(), "PATCH", `/v1/products/${productId}`, { srcUrl: "https://lost.hosts-f.test" });
  await signDocument(productId, "lost.hosts-f.test", addDays(FIXED_NOW, 20));
  record.splice(0, record.length, ...record.filter((item) => item.type !== "TXT"));
  const first = await recheckProductHosts(harness.deps);
  expect(first).toMatchObject({ lost: 0 });
  await expect(hostServes(harness.db, host.host, FIXED_NOW)).resolves.not.toBeNull();
  await recheckProductHosts(harness.deps);
  const third = await recheckProductHosts(harness.deps);
  expect(third).toMatchObject({ lost: 1 });
  const [row] = await harness.db.select().from(productHosts).where(eq(productHosts.id, host.id));
  expect(row?.verifiedAt).toBeNull();
  expect(row?.aliasUntil?.getTime()).toBeGreaterThan(addDays(FIXED_NOW, 20).getTime());
  await expect(hostServes(harness.db, host.host, FIXED_NOW)).resolves.not.toBeNull();
  await expect(productSrc(harness.deps, await productRow(productId), "test")).resolves.toBe(
    harness.deps.config.MARQUEKEY_PUBLIC_URL,
  );
  const lost = await harness.db.select().from(events).where(eq(events.action, "host.verification_lost"));
  expect(lost.find((event) => event.data.productId === productId)).toBeDefined();
  record.push({ name: `_marquekey.${host.host}`, type: "TXT", data: host.verificationRecord?.value ?? "" });
  const again = await harness.request(owner(), "POST", `/v1/product-hosts/${host.id}/check`);
  expect(again.json).toMatchObject({ host: { status: "verified", aliasUntil: null } });
});

test("the hosts of another vendor answer 404 like hosts that do not exist", async () => {
  const productId = await newProduct();
  const created = await addHost(productId, "private.hosts-a.test");
  const stranger = { vendorId: fixtureId(random, "ven_"), mode: "test" as const, resellerId: null };
  const foreign = await harness.request(stranger, "GET", `/v1/products/${productId}/hosts`);
  const ghost = await harness.request(stranger, "GET", `/v1/products/${fixtureId(random, "prod_")}/hosts`);
  expect(foreign.status).toBe(404);
  expect(foreign.json).toEqual(ghost.json);
  const crossed = await harness.request(stranger, "DELETE", `/v1/product-hosts/${(created.json as HostView).id}`);
  expect(crossed.status).toBe(404);
});

test("a host under cloud.vendorHostDomain is reserved for the vendor addresses and is never declared", async () => {
  const productId = await newProduct();
  await harness.db
    .insert(instanceSettings)
    .values({ key: "cloud.vendorHostDomain", value: "vendors.test" })
    .onConflictDoUpdate({ target: instanceSettings.key, set: { value: "vendors.test" } });
  const answers = [];
  for (const host of ["acme-cloud.vendors.test", "futureco.vendors.test", "deep.label.vendors.test", "vendors.test"]) {
    const response = await addHost(productId, host);
    answers.push([host, response.status, (response.json as { code?: string }).code]);
  }
  await harness.db.delete(instanceSettings).where(eq(instanceSettings.key, "cloud.vendorHostDomain"));
  expect(answers).toEqual([
    ["acme-cloud.vendors.test", 400, "invalid_request"],
    ["futureco.vendors.test", 400, "invalid_request"],
    ["deep.label.vendors.test", 400, "invalid_request"],
    ["vendors.test", 400, "invalid_request"],
  ]);
  expect(await harness.db.select().from(productHosts).where(eq(productHosts.productId, productId))).toEqual([]);
});

test("concurrent additions never go past the limit of hosts per product", async () => {
  const productId = await newProduct();
  await harness.db
    .insert(instanceSettings)
    .values({ key: "productHosts.maxPerProduct", value: 3 })
    .onConflictDoUpdate({ target: instanceSettings.key, set: { value: 3 } });
  try {
    const results = await runConcurrently(4, (index) => addHost(productId, `race-${index}.hosts-f.test`));
    const statuses = results.map((result) => (result.status === "fulfilled" ? result.value.status : 0)).sort();
    expect(statuses).toEqual([201, 201, 201, 409]);
    expect(await harness.db.select().from(productHosts).where(eq(productHosts.productId, productId))).toHaveLength(3);
  } finally {
    await harness.db.delete(instanceSettings).where(eq(instanceSettings.key, "productHosts.maxPerProduct"));
  }
});

test("each owner counts only its own hosts that are not retired against the limit of hosts per product", async () => {
  const setup = await shops.vendor();
  const shop = await shops.partner(setup);
  const productId = setup.scope.productId;
  const owner: TestPrincipal = { vendorId: setup.scope.vendorId, mode: "test", resellerId: null };
  const hostsOf = async (resellerId: string | null) =>
    (
      await harness.db
        .select()
        .from(productHosts)
        .where(
          and(
            eq(productHosts.productId, productId),
            resellerId === null ? isNull(productHosts.resellerId) : eq(productHosts.resellerId, resellerId),
          ),
        )
    ).length;
  const limit = Math.max(await hostsOf(null), await hostsOf(shop.id)) + 2;
  await harness.db
    .insert(instanceSettings)
    .values({ key: "productHosts.maxPerProduct", value: limit })
    .onConflictDoUpdate({ target: instanceSettings.key, set: { value: limit } });
  try {
    const fill = async (principal: TestPrincipal, prefix: string, resellerId: string | null) => {
      const statuses = [];
      for (let index = await hostsOf(resellerId); index <= limit; index += 1) {
        statuses.push((await add(principal, `${prefix}${index}.quota.test`)).status);
      }
      return statuses;
    };
    const add = (principal: TestPrincipal, host: string) =>
      harness.request(principal, "POST", `/v1/products/${productId}/hosts`, { host, mode: "test" });
    const byReseller = await fill(shop.admin, "r", shop.id);
    expect(byReseller.at(-1)).toBe(409);
    expect(byReseller.slice(0, -1).every((status) => status === 201)).toBe(true);
    const byVendor = await fill(owner, "v", null);
    expect(byVendor.at(-1)).toBe(409);
    expect(byVendor.slice(0, -1).every((status) => status === 201)).toBe(true);
    const now = harness.clock.now();
    await harness.db
      .update(productHosts)
      .set({ retiredAt: now, aliasUntil: addDays(now, 1) })
      .where(and(eq(productHosts.productId, productId), eq(productHosts.host, `v${limit - 1}.quota.test`)));
    expect((await add(owner, "again.quota.test")).status).toBe(201);
    expect((await add(owner, "over.quota.test")).status).toBe(409);
  } finally {
    await harness.db.delete(instanceSettings).where(eq(instanceSettings.key, "productHosts.maxPerProduct"));
  }
});
