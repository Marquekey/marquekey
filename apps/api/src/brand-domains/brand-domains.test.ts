import { expect, test } from "bun:test";
import { brandDomains } from "@marquekey/db/brands";
import { domainCertificates } from "@marquekey/db/cloud-domains";
import { events } from "@marquekey/db/events";
import { notificationEvents } from "@marquekey/db/notifications";
import { productHosts } from "@marquekey/db/product-hosts";
import { instanceSettings } from "@marquekey/db/settings";
import { storeSettings } from "@marquekey/db/store-settings";
import { fixtureId, seededRandom } from "@marquekey/db/testing/fixtures";
import { addDays } from "@marquekey/platform/time";
import { and, eq } from "drizzle-orm";
import { startTestDns } from "../infra/dns.test-server.ts";
import { servedSite } from "../infra/host-routing.ts";
import { FIXED_NOW, type TestPrincipal, useHarness } from "../infra/testing.ts";
import { INTERNAL_HEADER, storeTlsAskSecret } from "../internal/internal.service.ts";
import { storeScopeOfHost } from "../store/store.quote.ts";
import { recheckBrandDomains } from "./brand-domains.service.ts";

const random = seededRandom("brand-domains");
const harness = useHarness("brand_domains");
const ASK_SECRET = "a".repeat(48);

const ZONES = ["bd-a.test", "bd-b.test", "bd-c.test", "bd-d.test", "bd-e.test", "bd-f.test"];
const dns = await startTestDns();
dns.network.roots = ["11.0.7.1"];
await dns.serve("11.0.7.1", {
  "": [
    { name: "test", type: "NS", data: "ns.nic.test" },
    { name: "ns.nic.test", type: "A", data: "11.0.7.2" },
  ],
});
await dns.serve("11.0.7.2", {
  test: ZONES.flatMap((zone) => [
    { name: zone, type: "NS" as const, data: `ns1.${zone}` },
    { name: `ns1.${zone}`, type: "A" as const, data: "11.0.7.3" },
  ]),
});
await dns.serve(
  "11.0.7.3",
  Object.fromEntries(
    ZONES.map((zone) => [
      zone,
      [
        { name: zone, type: "NS" as const, data: `ns1.${zone}` },
        { name: `ns1.${zone}`, type: "A" as const, data: "11.0.7.3" },
      ],
    ]),
  ),
);

interface DomainView {
  id: string;
  host: string;
  purpose: string;
  source: string;
  status: string;
  graceUntil: string | null;
  verificationRecord: { name: string; value: string } | null;
  routingRecord: { type: string; name: string; value: string };
}

const BRAND = {
  name: "Acme",
  colors: {
    light: { primary: "#1d4ed8", accent: "#e0e7ff", background: "#ffffff", foreground: "#111827" },
    dark: { primary: "#93c5fd", accent: "#1e293b", background: "#0b1120", foreground: "#f9fafb" },
  },
};

const ownerOf = (vendorId: string): TestPrincipal => ({ vendorId, mode: "test", resellerId: null });

let counter = 0;
async function vendor() {
  const owner = ownerOf(fixtureId(random, "ven_"));
  const brand = await harness.request(owner, "POST", "/v1/brands", BRAND);
  expect(brand.status).toBe(201);
  const slug = `bd-${counter++}`;
  const product = await harness.request(owner, "POST", "/v1/products", { slug, name: "Domains product" });
  const productId = (product.json as { id: string }).id;
  await harness.db
    .update(storeSettings)
    .set({ storeEnabled: true, portalEnabled: true })
    .where(eq(storeSettings.productId, productId));
  harness.deps.dns = dns.network;
  return { owner, brandId: (brand.json as { id: string }).id, productId, slug };
}

async function addDomain(owner: TestPrincipal, brandId: string, host: string, purpose = "store") {
  harness.deps.dns = dns.network;
  return harness.request(owner, "POST", `/v1/brands/${brandId}/domains`, { host, purpose });
}

const zoneOf = (host: string) => host.split(".").slice(-2).join(".");

function publishTxt(domain: DomainView) {
  const records = dns.records("11.0.7.3", zoneOf(domain.host));
  records.push({
    name: domain.verificationRecord?.name ?? "",
    type: "TXT",
    data: domain.verificationRecord?.value ?? "",
  });
  return () => {
    const index = records.findIndex((record) => record.data === domain.verificationRecord?.value);
    records.splice(index, 1);
  };
}

async function verified(owner: TestPrincipal, domain: DomainView) {
  const remove = publishTxt(domain);
  const checked = await harness.request(owner, "POST", `/v1/brand-domains/${domain.id}/check`);
  expect(checked.json).toMatchObject({ domain: { status: "verified" }, check: { verified: true } });
  return remove;
}

async function tlsAllowed(host: string) {
  await storeTlsAskSecret(harness.deps, ASK_SECRET);
  const response = await harness.request(null, "GET", `/v1/internal/tls-allowed?domain=${host}`, undefined, {
    headers: { [INTERNAL_HEADER]: ASK_SECRET },
  });
  return response.status;
}

const brandAt = (host: string) => harness.request(null, "GET", `http://${host}/v1/public/brand`);

test("a domain is verified by a TXT record at _marquekey.<host>; until then it serves nothing and gets no certificate", async () => {
  const { owner, brandId, slug } = await vendor();
  const created = await addDomain(owner, brandId, "Store.BD-A.test.");
  expect(created.status).toBe(201);
  const domain = created.json as DomainView;
  expect(domain).toMatchObject({ host: "store.bd-a.test", purpose: "store", source: "dns", status: "pending" });
  expect(domain.verificationRecord?.name).toBe("_marquekey.store.bd-a.test");
  expect(domain.routingRecord).toEqual({ type: "CNAME", name: "store.bd-a.test", value: "localhost" });
  const early = await brandAt(domain.host);
  expect(early.status).toBe(404);
  expect(early.text).toBe("Not found");
  await expect(storeScopeOfHost(harness.deps, domain.host, slug)).rejects.toMatchObject({
    code: "domain_not_verified",
  });
  expect(await tlsAllowed(domain.host)).toBe(404);
  const missing = await harness.request(owner, "POST", `/v1/brand-domains/${domain.id}/check`);
  expect(missing.json).toMatchObject({ domain: { status: "pending" }, check: { verified: false } });
  await verified(owner, domain);
  expect((await brandAt(domain.host)).json).toMatchObject({ configured: true, name: "Acme" });
  expect(await tlsAllowed(domain.host)).toBe(200);
  expect(await tlsAllowed("STORE.bd-a.test")).toBe(200);
  const [added] = await harness.db
    .select({ action: events.action })
    .from(events)
    .where(and(eq(events.vendorId, owner.vendorId), eq(events.action, "domain.verified")));
  expect(added).toBeDefined();
});

test("a store domain resolves the product by slug, the vendor only, and live mode", async () => {
  const { owner, brandId, productId, slug } = await vendor();
  const other = await vendor();
  const domain = (await addDomain(owner, brandId, "shop.bd-b.test")).json as DomainView;
  await verified(owner, domain);
  await expect(storeScopeOfHost(harness.deps, domain.host, slug)).resolves.toEqual({
    vendorId: owner.vendorId,
    productId,
    mode: "live",
    resellerId: null,
  });
  await expect(storeScopeOfHost(harness.deps, domain.host, other.slug)).rejects.toMatchObject({ code: "not_found" });
  await expect(storeScopeOfHost(harness.deps, "nobody.bd-b.test", slug)).rejects.toMatchObject({ code: "not_found" });
  const options = await harness.request(null, "GET", `http://${domain.host}/v1/store/auth/options`);
  expect(options.status).toBe(200);
  await harness.db
    .update(storeSettings)
    .set({ storeEnabled: false, portalEnabled: false })
    .where(eq(storeSettings.productId, productId));
  const closed = await harness.request(null, "GET", `http://${domain.host}/v1/store/auth/options`);
  expect(closed.json).toMatchObject({ code: "store_disabled" });
});

test("a store host serves the portal at /portal until the brand has a verified portal domain", async () => {
  const { owner, brandId } = await vendor();
  const store = (await addDomain(owner, brandId, "store.bd-c.test")).json as DomainView;
  await verified(owner, store);
  await expect(servedSite(harness.deps, store.host, "portal")).resolves.toMatchObject({
    portalPath: "/portal",
    servesStore: true,
  });
  const portal = (await addDomain(owner, brandId, "portal.bd-c.test", "portal")).json as DomainView;
  await expect(servedSite(harness.deps, store.host, "portal")).resolves.toMatchObject({
    portalPath: "/portal",
  });
  await verified(owner, portal);
  await expect(servedSite(harness.deps, store.host, "portal")).resolves.toBeNull();
  await expect(servedSite(harness.deps, store.host, "store")).resolves.toMatchObject({ portalPath: null });
  await expect(servedSite(harness.deps, portal.host, "portal")).resolves.toMatchObject({ portalPath: "" });
  await expect(servedSite(harness.deps, portal.host, "store")).resolves.toBeNull();
  const email = (await addDomain(owner, brandId, "mail.bd-c.test", "email")).json as DomainView;
  await verified(owner, email);
  await expect(servedSite(harness.deps, email.host)).resolves.toBeNull();
  expect(await tlsAllowed(email.host)).toBe(404);
});

test("one domain per purpose and brand, and a host belongs to one vendor and one table", async () => {
  const { owner, brandId, productId } = await vendor();
  const other = await vendor();
  const one = (await addDomain(owner, brandId, "one.bd-d.test")).json as DomainView;
  expect(one.status).toBe("pending");
  const second = await addDomain(owner, brandId, "two.bd-d.test");
  expect(second.status).toBe(409);
  expect(second.json).toMatchObject({ code: "brand_domain_exists" });
  const removeTxt = await verified(owner, one);
  const taken = await addDomain(other.owner, other.brandId, "one.bd-d.test", "portal");
  expect(taken.json).toMatchObject({ code: "host_taken" });
  await harness.db.insert(productHosts).values({
    id: fixtureId(random, "host_"),
    vendorId: owner.vendorId,
    productId,
    host: "served.bd-d.test",
    source: "txt",
    verificationToken: "token",
    verifiedAt: FIXED_NOW,
  });
  expect((await addDomain(owner, brandId, "served.bd-d.test", "portal")).json).toMatchObject({ code: "host_taken" });
  expect((await addDomain(owner, brandId, "localhost.test", "email")).status).toBe(201);
  expect((await addDomain(owner, brandId, "not a host", "portal")).status).toBe(400);
  const foreign = await harness.request(owner, "GET", `/v1/brands/${other.brandId}/domains`);
  expect(foreign.status).toBe(404);
  const list = await harness.request(owner, "GET", `/v1/brands/${brandId}/domains`);
  expect((list.json as { data: DomainView[] }).data.map((row) => row.purpose).sort()).toEqual(["email", "store"]);
  expect((await harness.request(owner, "DELETE", `/v1/brand-domains/${one.id}`)).status).toBe(200);
  removeTxt();
});

test("a host declared with --host is verified at once without a TXT record", async () => {
  await harness.db
    .insert(instanceSettings)
    .values({ key: "installer.hosts", value: ["declared.bd-e.test"] })
    .onConflictDoUpdate({ target: instanceSettings.key, set: { value: ["declared.bd-e.test"] } });
  const { owner, brandId } = await vendor();
  const created = await addDomain(owner, brandId, "declared.bd-e.test");
  expect(created.json).toMatchObject({ source: "installer", status: "verified", verificationRecord: null });
  expect(await tlsAllowed("declared.bd-e.test")).toBe(200);
  const result = await recheckBrandDomains(harness.deps);
  expect(result.lost).toBe(0);
});

test("a lost TXT record keeps the domain serving for the grace days with a notice, then it fails; it comes back when the record does", async () => {
  const { owner, brandId, slug } = await vendor();
  const domain = (await addDomain(owner, brandId, "grace.bd-f.test")).json as DomainView;
  const removeTxt = await verified(owner, domain);
  removeTxt();
  harness.clock.set(addDays(FIXED_NOW, 1));
  const lost = await recheckBrandDomains(harness.deps);
  expect(lost.lost).toBe(1);
  const [failing] = await harness.db.select().from(brandDomains).where(eq(brandDomains.id, domain.id));
  expect(failing).toMatchObject({ status: "failing", graceUntil: addDays(FIXED_NOW, 8) });
  const notices = await harness.db
    .select({ type: notificationEvents.type })
    .from(notificationEvents)
    .where(eq(notificationEvents.vendorId, owner.vendorId));
  expect(notices.map((row) => row.type)).toContain("domain.verification_lost");
  expect((await storeScopeOfHost(harness.deps, domain.host, slug)).vendorId).toBe(owner.vendorId);
  expect(await tlsAllowed(domain.host)).toBe(200);
  harness.clock.set(addDays(FIXED_NOW, 8));
  const ended = await recheckBrandDomains(harness.deps);
  expect(ended.failed).toBe(1);
  const [failed] = await harness.db.select().from(brandDomains).where(eq(brandDomains.id, domain.id));
  expect(failed).toMatchObject({ status: "failed", verifiedAt: null, graceUntil: null });
  await expect(storeScopeOfHost(harness.deps, domain.host, slug)).rejects.toMatchObject({
    code: "domain_not_verified",
  });
  expect(await tlsAllowed(domain.host)).toBe(404);
  const back = publishTxt(domain);
  harness.clock.set(addDays(FIXED_NOW, 10));
  await recheckBrandDomains(harness.deps);
  const [restored] = await harness.db.select().from(brandDomains).where(eq(brandDomains.id, domain.id));
  expect(restored).toMatchObject({ status: "verified" });
  back();
  const removed = await harness.request(owner, "DELETE", `/v1/brand-domains/${domain.id}`);
  expect(removed.status).toBe(200);
  await expect(storeScopeOfHost(harness.deps, domain.host, slug)).rejects.toMatchObject({ code: "not_found" });
  expect((await harness.request(owner, "DELETE", `/v1/brand-domains/${domain.id}`)).status).toBe(404);
});

test("a pending domain is removed after the pending days and frees its host", async () => {
  const { owner, brandId } = await vendor();
  const domain = (await addDomain(owner, brandId, "stale.bd-a.test", "portal")).json as DomainView;
  harness.clock.set(addDays(FIXED_NOW, 8));
  const result = await recheckBrandDomains(harness.deps);
  expect(result.removed).toBeGreaterThan(0);
  expect(await harness.db.select().from(brandDomains).where(eq(brandDomains.id, domain.id))).toEqual([]);
  harness.clock.set(FIXED_NOW);
  const other = await vendor();
  expect((await addDomain(other.owner, other.brandId, "stale.bd-a.test", "portal")).status).toBe(201);
});

test("a pending domain of one vendor blocks no other vendor, and the first to verify keeps the host", async () => {
  const first = await vendor();
  const second = await vendor();
  const pending = (await addDomain(first.owner, first.brandId, "shared.bd-b.test")).json as DomainView;
  const contender = await addDomain(second.owner, second.brandId, "shared.bd-b.test");
  expect(contender.status).toBe(201);
  const removeTxt = await verified(second.owner, contender.json as DomainView);
  const lateTxt = publishTxt(pending);
  const late = await harness.request(first.owner, "POST", `/v1/brand-domains/${pending.id}/check`);
  expect(late.status).toBe(409);
  expect(late.json).toMatchObject({ code: "host_taken" });
  harness.clock.set(addDays(FIXED_NOW, 1));
  await recheckBrandDomains(harness.deps);
  const [kept] = await harness.db.select().from(brandDomains).where(eq(brandDomains.id, pending.id));
  expect(kept).toMatchObject({ status: "pending", verifiedAt: null });
  expect((await storeScopeOfHost(harness.deps, "shared.bd-b.test", second.slug)).vendorId).toBe(second.owner.vendorId);
  lateTxt();
  removeTxt();
  harness.clock.set(FIXED_NOW);
  await addDomain(first.owner, first.brandId, "src.bd-b.test", "portal");
  const host = await harness.request(second.owner, "POST", `/v1/products/${second.productId}/hosts`, {
    host: "src.bd-b.test",
  });
  expect(host.status).toBe(201);
  const hostView = host.json as DomainView;
  const records = dns.records("11.0.7.3", "bd-b.test");
  records.push({
    name: hostView.verificationRecord?.name ?? "",
    type: "TXT",
    data: hostView.verificationRecord?.value ?? "",
  });
  const checked = await harness.request(second.owner, "POST", `/v1/product-hosts/${hostView.id}/check`);
  expect(checked.json).toMatchObject({ host: { status: "verified" }, check: { verified: true } });
  records.pop();
});

test("the list shows the state of the certificate of a domain with its last error and retry time", async () => {
  const { owner, brandId } = await vendor();
  const domain = (await addDomain(owner, brandId, "store.bd-b.test")).json as DomainView;
  const listed = async () =>
    (
      (await harness.request(owner, "GET", `/v1/brands/${brandId}/domains`)).json as {
        data: { certificate: unknown }[];
      }
    ).data[0]?.certificate;
  expect(await listed()).toBeNull();
  await harness.db.insert(domainCertificates).values({
    id: fixtureId(random, "cert_"),
    vendorId: owner.vendorId,
    host: domain.host,
    kind: "store",
    status: "failed",
    attempts: 3,
    lastError: "dns_challenge_failed",
    retryAfter: FIXED_NOW,
  });
  expect(await listed()).toEqual({
    status: "failed",
    lastError: "dns_challenge_failed",
    retryAfter: FIXED_NOW.toISOString(),
    notAfter: null,
  });
  const checked = await harness.request(owner, "POST", `/v1/brand-domains/${domain.id}/check`);
  expect((checked.json as { domain: { certificate: unknown } }).domain.certificate).toEqual(await listed());
});
