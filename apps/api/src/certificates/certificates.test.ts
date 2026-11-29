import { expect, test } from "bun:test";
import { createPrivateKey, createPublicKey, verify, X509Certificate } from "node:crypto";
import { brandDomains } from "@marquekey/db/brands";
import { acmeIssuances, domainCertificates } from "@marquekey/db/cloud-domains";
import { vendorPlans } from "@marquekey/db/cloud-plans";
import { vendorSuspensions } from "@marquekey/db/cloud-vendors";
import { events } from "@marquekey/db/events";
import { notificationEvents } from "@marquekey/db/notifications";
import { productHosts } from "@marquekey/db/product-hosts";
import { instanceSettings } from "@marquekey/db/settings";
import { makeBrand, makeBrandDomain } from "@marquekey/db/testing/brands.factory";
import { makeDomainCertificate } from "@marquekey/db/testing/cloud-domains.factory";
import { createFixtureContext, type FixtureContext } from "@marquekey/db/testing/fixtures";
import { makeProduct } from "@marquekey/db/testing/products.factory";
import { makeVendor } from "@marquekey/db/testing/vendors.factory";
import { vendors } from "@marquekey/db/vendors";
import { newId } from "@marquekey/platform/ids";
import { and, eq, sql } from "drizzle-orm";
import { planIdOfKey } from "../cloud-plans/cloud-plans.service.ts";
import { brandOf } from "../emails/emails.queue.ts";
import { layoutText } from "../emails/emails.render.ts";
import { CLIENT_IP_HEADER } from "../infra/client-ip.ts";
import { useHarness } from "../infra/testing.ts";
import { INTERNAL_HEADER, storeTlsAskSecret } from "../internal/internal.service.ts";
import { seedProfile } from "../profiles/profiles.service.ts";
import { createEdgeApp } from "./certificates.edge.ts";
import { issueDueCertificates } from "./certificates.issue.ts";
import { acmeAccountKeys, certificateKeyAad, FALLBACK_EAB_SECRET, storeTlsSecret } from "./certificates.service.ts";
import { createCertificatesLab } from "./certificates.test-lab.ts";

const harness = useHarness("certificates");
const SECRET = "e".repeat(48);
const EDGE_IP = "10.20.0.7";
const HOST_DOMAIN = "vendors.example.test";
const noSleep = async () => {};
let seeds = 0;
let labPromise: ReturnType<typeof createCertificatesLab> | null = null;
const lab = () => {
  labPromise ??= createCertificatesLab(harness);
  return labPromise;
};

async function setSetting(key: string, value: unknown) {
  const stored = value === null ? sql`'null'::jsonb` : value;
  await harness.db
    .insert(instanceSettings)
    .values({ key, value: stored, updatedAt: harness.clock.now() })
    .onConflictDoUpdate({ target: instanceSettings.key, set: { value: stored } });
}

async function openCloud() {
  const { primary } = await lab();
  await seedProfile(harness.deps, "cloud");
  await harness.db.delete(domainCertificates);
  await harness.db.delete(productHosts);
  await harness.db.delete(brandDomains);
  await harness.db.delete(acmeIssuances);
  await setSetting("cloud.vendorHostDomain", HOST_DOMAIN);
  await setSetting("tls.acme.directoryUrl", primary.directoryUrl);
  await setSetting("tls.acme.fallbackDirectoryUrl", null);
  await setSetting("cloud.edge.allowedCidrs", ["10.20.0.0/16"]);
  await storeTlsAskSecret(harness.deps, SECRET);
  primary.rateLimitedSeconds = null;
  primary.renewalWindow = null;
}

async function vendorWith(planKey = "starter") {
  seeds += 1;
  const ctx = createFixtureContext(harness.sql, {
    seed: `certificates:${seeds}`,
    tenant: { mode: "live" },
    sealer: harness.sealForFixtures,
  });
  await makeVendor(ctx);
  await makeProduct(ctx);
  const planId = await harness.db.transaction((tx) => planIdOfKey(tx, planKey));
  await harness.db
    .insert(vendorPlans)
    .values({ vendorId: ctx.tenant.vendorId, planId: planId ?? "", assignedBy: "operator" });
  const [vendor] = await harness.db.select().from(vendors).where(eq(vendors.id, ctx.tenant.vendorId));
  return { ctx, vendorId: ctx.tenant.vendorId, slug: vendor?.slug ?? "" };
}

async function srcHost(ctx: FixtureContext, host: string, overrides: Partial<typeof productHosts.$inferInsert> = {}) {
  await harness.db.insert(productHosts).values({
    id: newId("host_", harness.clock.now()),
    vendorId: ctx.tenant.vendorId,
    productId: ctx.tenant.productId,
    host,
    source: "txt",
    verificationToken: "token",
    verifiedAt: harness.clock.now(),
    ...overrides,
  });
}

async function storeDomain(ctx: FixtureContext, host: string) {
  const brand = await makeBrand(ctx);
  await makeBrandDomain(ctx, { brand, host, status: "verified", verifiedAt: harness.clock.now() });
}

async function activeCertificate(ctx: FixtureContext, host: string, vendorId: string | null = ctx.tenant.vendorId) {
  const id = newId("crt_", harness.clock.now());
  const scope = vendorId === null ? ("instance" as const) : { vendorId };
  const keyEnc = await harness.deps.secrets.seal(harness.db, scope, `key-of-${host}`, certificateKeyAad({ id }));
  await makeDomainCertificate(ctx, {
    id,
    vendorId,
    host,
    kind: vendorId === null ? "platform_wildcard" : "src",
    status: "active",
    notAfter: new Date(harness.clock.now().getTime() + 30 * 86_400_000),
    keyEnc,
  });
}

const edge = () => createEdgeApp(harness.apiDeps);

function edgeRequest(path: string, headers: Record<string, string> = { [INTERNAL_HEADER]: SECRET }) {
  return edge().request(path, { headers: { [CLIENT_IP_HEADER]: EDGE_IP, ...headers } });
}

const ask = async (domain: string) =>
  (await edgeRequest(`/internal/tls/ask?domain=${encodeURIComponent(domain)}`)).status;
const certificateFor = (name: string) =>
  edgeRequest(`/internal/tls/certificate?server_name=${encodeURIComponent(name)}`);

async function certificateOf(host: string) {
  const [row] = await harness.db.select().from(domainCertificates).where(eq(domainCertificates.host, host));
  return row;
}

test("verified hosts get their certificates by HTTP-01 and DNS-01, sealed with the key of their vendor", async () => {
  await openCloud();
  const { deps, dns01 } = await lab();
  const a = await vendorWith();
  const b = await vendorWith();
  await srcHost(a.ctx, "licenses.alpha.test");
  await storeDomain(a.ctx, "store.alpha.test");
  await srcHost(b.ctx, "licenses.beta.test");
  await srcHost(b.ctx, "pending.beta.test", { verifiedAt: null });

  const result = await issueDueCertificates(deps, { sleep: noSleep, dns01 });

  expect(result).toMatchObject({ added: 4, issued: 4, failed: 0 });
  expect(await certificateOf("pending.beta.test")).toBeUndefined();
  const source = await certificateOf("licenses.alpha.test");
  expect(source).toMatchObject({ status: "active", kind: "src", vendorId: a.vendorId, attempts: 0 });
  expect(source?.keyEnc?.startsWith("v2.")).toBe(true);
  const key = await harness.deps.secrets.open(
    harness.db,
    { vendorId: a.vendorId },
    source?.keyEnc ?? "",
    certificateKeyAad({ id: source?.id ?? "" }),
  );
  expect(key).toStartWith("-----BEGIN PRIVATE KEY-----");
  await expect(
    harness.deps.secrets.open(
      harness.db,
      { vendorId: b.vendorId },
      source?.keyEnc ?? "",
      certificateKeyAad({ id: source?.id ?? "" }),
    ),
  ).rejects.toThrow();
  expect(await certificateOf("store.alpha.test")).toMatchObject({ status: "active", kind: "store" });
  const wildcard = await certificateOf(`*.${HOST_DOMAIN}`);
  expect(wildcard).toMatchObject({ status: "active", kind: "platform_wildcard", vendorId: null });
  expect(new X509Certificate(wildcard?.certPem ?? "").subjectAltName).toBe(`DNS:*.${HOST_DOMAIN}`);
  const issued = await harness.db
    .select({ data: events.data })
    .from(events)
    .where(and(eq(events.vendorId, a.vendorId), eq(events.action, "domain.certificate_issued")));
  expect(issued).toHaveLength(2);

  const served = await certificateFor("licenses.alpha.test");
  expect(served.status).toBe(200);
  const pem = await served.text();
  expect(new X509Certificate(pem).subjectAltName).toBe("DNS:licenses.alpha.test");
  expect(pem).toContain(key.trim());
  const slugHost = await certificateFor(`${a.slug}.${HOST_DOMAIN}`);
  expect(new X509Certificate(await slugHost.text()).subjectAltName).toBe(`DNS:*.${HOST_DOMAIN}`);
  expect(await ask("LICENSES.beta.test")).toBe(200);
  expect(await ask("pending.beta.test")).toBe(404);
  expect(await ask("unknown.example.test")).toBe(404);
  expect(await ask(`nobody.${HOST_DOMAIN}`)).toBe(404);
  expect((await certificateFor("unknown.example.test")).status).toBe(204);

  await harness.db.delete(productHosts).where(eq(productHosts.host, "licenses.beta.test"));
  await issueDueCertificates(deps, { sleep: noSleep, dns01 });
  expect(await certificateOf("licenses.beta.test")).toBeUndefined();
});

function derElement(bytes: Buffer, at: number) {
  const first = bytes[at + 1] ?? 0;
  const lengthBytes = first < 0x80 ? 0 : first & 0x7f;
  const length = lengthBytes === 0 ? first : bytes.readUIntBE(at + 2, lengthBytes);
  const content = at + 2 + lengthBytes;
  return { start: at, content, end: content + length };
}

function parseCsr(encoded: string) {
  const csr = Buffer.from(encoded, "base64url");
  const info = derElement(csr, derElement(csr, 0).content);
  const algorithm = derElement(csr, info.end);
  const signature = derElement(csr, algorithm.end);
  const version = derElement(csr, info.content);
  const subject = derElement(csr, version.end);
  const spki = derElement(csr, subject.end);
  return {
    info: csr.subarray(info.start, info.end),
    algorithm: csr.subarray(algorithm.content, algorithm.end),
    signature: csr.subarray(signature.content + 1, signature.end),
    publicKey: createPublicKey({ key: csr.subarray(spki.start, spki.end), format: "der", type: "spki" }),
  };
}

test("the ACME account and the certificate keys are P-384, the account signs with ES384 and the CSR with SHA-384", async () => {
  await openCloud();
  const { deps, dns01, primary } = await lab();
  primary.signatures.length = 0;
  primary.csrs.length = 0;
  const a = await vendorWith();
  await srcHost(a.ctx, "licenses.p384.test");

  expect(await issueDueCertificates(deps, { sleep: noSleep, dns01 })).toMatchObject({ failed: 0 });

  expect(primary.accountJwk?.crv).toBe("P-384");
  expect(primary.signatures.length).toBeGreaterThan(0);
  expect(primary.signatures.every((signature) => signature.alg === "ES384")).toBe(true);
  expect(primary.signatures.every((signature) => signature.bytes === 96 && signature.valid)).toBe(true);
  const stored = await crypto.subtle.exportKey("jwk", (await acmeAccountKeys(harness.deps)).publicKey);
  expect(stored).toMatchObject({ kty: "EC", crv: "P-384", x: primary.accountJwk?.x, y: primary.accountJwk?.y });
  expect(primary.csrs.length).toBeGreaterThan(0);
  for (const encoded of primary.csrs) {
    const csr = parseCsr(encoded);
    expect(csr.publicKey.asymmetricKeyDetails?.namedCurve).toBe("secp384r1");
    expect(csr.algorithm.toString("hex")).toBe("06082a8648ce3d040303");
    expect(verify("sha384", csr.info, csr.publicKey, csr.signature)).toBe(true);
  }
  const certificate = await certificateOf("licenses.p384.test");
  const key = await harness.deps.secrets.open(
    harness.db,
    { vendorId: a.vendorId },
    certificate?.keyEnc ?? "",
    certificateKeyAad({ id: certificate?.id ?? "" }),
  );
  expect(createPrivateKey(key).asymmetricKeyDetails?.namedCurve).toBe("secp384r1");
});

test("the edge never hands out the certificate of another vendor, nor of external hosts", async () => {
  await openCloud();
  const a = await vendorWith();
  const b = await vendorWith();
  await srcHost(b.ctx, "moved.example.test");
  await activeCertificate(a.ctx, "moved.example.test");
  await srcHost(a.ctx, "gone.example.test", { source: "external" });
  await activeCertificate(a.ctx, "gone.example.test");

  expect(await ask("moved.example.test")).toBe(404);
  expect((await certificateFor("moved.example.test")).status).toBe(204);
  expect(await ask("gone.example.test")).toBe(404);
  expect((await certificateFor("gone.example.test")).status).toBe(204);
});

test("the edge answers for every vendor state but deleted, and closes store and portal while deleting or blocked", async () => {
  await openCloud();
  const world = await vendorWith();
  await srcHost(world.ctx, "src.state.test");
  await activeCertificate(world.ctx, "src.state.test");
  await storeDomain(world.ctx, "store.state.test");
  await activeCertificate(world.ctx, "store.state.test");
  await activeCertificate(world.ctx, `*.${HOST_DOMAIN}`, null);
  const slugHost = `${world.slug}.${HOST_DOMAIN}`;
  const setStatus = (status: typeof vendors.$inferInsert.status, reservedUntil: Date | null = null) =>
    harness.db.update(vendors).set({ status, reservedUntil }).where(eq(vendors.id, world.vendorId));

  for (const status of ["active", "read_only", "restricted", "suspended", "moving"] as const) {
    await setStatus(status);
    expect([status, await ask("src.state.test"), await ask("store.state.test"), await ask(slugHost)]).toEqual([
      status,
      200,
      200,
      200,
    ]);
  }
  await setStatus("deleting");
  expect([await ask("src.state.test"), await ask("store.state.test"), await ask(slugHost)]).toEqual([200, 404, 200]);
  await setStatus("suspended");
  await harness.db
    .insert(vendorSuspensions)
    .values({ vendorId: world.vendorId, reason: "legal", blockInstances: true });
  expect([await ask("src.state.test"), await ask("store.state.test")]).toEqual([200, 404]);
  await setStatus("deleted", new Date(harness.clock.now().getTime() + 86_400_000));
  expect([await ask("src.state.test"), await ask("store.state.test"), await ask(slugHost)]).toEqual([404, 404, 200]);
  await setStatus("deleted", new Date(harness.clock.now().getTime() - 1000));
  expect(await ask(slugHost)).toBe(404);
});

test("the old slug of a vendor keeps its certificate while its alias lasts", async () => {
  await openCloud();
  const world = await vendorWith();
  await activeCertificate(world.ctx, `*.${HOST_DOMAIN}`, null).catch(() => undefined);
  const oldHost = `${world.slug}.${HOST_DOMAIN}`;
  const renamed = `${world.slug}-renamed`;
  const setAlias = (until: Date) =>
    harness.db
      .update(vendors)
      .set({ slug: renamed, previousSlug: world.slug, slugAliasUntil: until })
      .where(eq(vendors.id, world.vendorId));
  await setAlias(new Date(harness.clock.now().getTime() + 86_400_000));
  expect([await ask(oldHost), await ask(`${renamed}.${HOST_DOMAIN}`)]).toEqual([200, 200]);
  await setAlias(new Date(harness.clock.now().getTime() - 1000));
  expect(await ask(oldHost)).toBe(404);
});

test("the internal endpoints answer 404 without the header, from another address, with an empty list, or outside cloud", async () => {
  await openCloud();
  const world = await vendorWith();
  await srcHost(world.ctx, "guarded.example.test");
  await activeCertificate(world.ctx, "guarded.example.test");
  const path = "/internal/tls/ask?domain=guarded.example.test";
  expect((await edgeRequest(path)).status).toBe(200);
  expect((await edgeRequest(path, {})).status).toBe(404);
  expect((await edgeRequest(path, { [INTERNAL_HEADER]: "wrong" })).status).toBe(404);
  expect((await edgeRequest(path, { [INTERNAL_HEADER]: SECRET, [CLIENT_IP_HEADER]: "192.0.2.1" })).status).toBe(404);
  expect((await edgeRequest("/internal/tls/certificate?server_name=guarded.example.test", {})).status).toBe(404);
  await setSetting("cloud.edge.allowedCidrs", []);
  expect((await edgeRequest(path)).status).toBe(404);
  expect((await harness.request(null, "GET", path)).status).toBe(404);
  await setSetting("instance.profile", "selfhosted");
  try {
    await setSetting("cloud.edge.allowedCidrs", ["10.20.0.0/16"]);
    expect((await edgeRequest(path)).status).toBe(404);
    expect((await harness.request(null, "GET", "/.well-known/acme-challenge/abcdefghijklmnopqrstuvwxyz")).status).toBe(
      404,
    );
  } finally {
    await setSetting("instance.profile", "cloud");
  }
});

test("a rate limited authority hands over to the backup authority with its external account", async () => {
  await openCloud();
  const { deps, primary, fallback } = await lab();
  await setSetting("cloud.vendorHostDomain", null);
  await setSetting("tls.acme.fallbackDirectoryUrl", fallback.directoryUrl);
  await storeTlsSecret(
    harness.deps,
    FALLBACK_EAB_SECRET,
    JSON.stringify({ keyId: "kid-1", hmacKey: "c2VjcmV0LWhtYWMta2V5" }),
  );
  const world = await vendorWith();
  await srcHost(world.ctx, "busy.example.test");
  primary.rateLimitedSeconds = 3600;

  await issueDueCertificates(deps, { sleep: noSleep });

  const row = await certificateOf("busy.example.test");
  expect(row).toMatchObject({ status: "active", issuerCa: fallback.directoryUrl });
  expect(fallback.eabKeyIds).toContain("kid-1");
  const reserved = await harness.db.select().from(acmeIssuances).where(eq(acmeIssuances.host, "busy.example.test"));
  expect(reserved.map((issuance) => issuance.directoryUrl)).toEqual([fallback.directoryUrl]);
});

test("without a backup a rate limit waits for Retry-After and warns the vendor at the first failure only", async () => {
  await openCloud();
  const { deps, primary } = await lab();
  await setSetting("cloud.vendorHostDomain", null);
  const world = await vendorWith();
  await srcHost(world.ctx, "limited.example.test");
  primary.rateLimitedSeconds = 7200;

  await issueDueCertificates(deps, { sleep: noSleep });
  const row = await certificateOf("limited.example.test");
  expect(row).toMatchObject({ status: "pending", attempts: 1 });
  expect(row?.retryAfter?.getTime()).toBe(harness.clock.now().getTime() + 7_200_000);
  expect(row?.lastError).toContain("rateLimited");
  harness.clock.advance(7_200_000);
  await issueDueCertificates(deps, { sleep: noSleep });
  expect(await certificateOf("limited.example.test")).toMatchObject({ status: "pending", attempts: 2 });
  const notices = await harness.db
    .select()
    .from(notificationEvents)
    .where(
      and(eq(notificationEvents.vendorId, world.vendorId), eq(notificationEvents.type, "domain.certificate_failed")),
    );
  expect(notices).toHaveLength(1);
  expect(await harness.db.select().from(acmeIssuances).where(eq(acmeIssuances.host, "limited.example.test"))).toEqual(
    [],
  );
});

test("a failed issuance frees its reservation even when the clock moves between admission and failure", async () => {
  await openCloud();
  const { deps, primary } = await lab();
  await setSetting("cloud.vendorHostDomain", null);
  const world = await vendorWith();
  await srcHost(world.ctx, "ticking.example.test");
  primary.rateLimitedSeconds = 60;
  let ticks = 0;
  const ticking = { ...deps, now: () => new Date(harness.clock.now().getTime() + ticks++) };
  for (let attempt = 0; attempt < 6; attempt++) {
    await issueDueCertificates(ticking, { sleep: noSleep });
    expect(await harness.db.select().from(acmeIssuances).where(eq(acmeIssuances.host, "ticking.example.test"))).toEqual(
      [],
    );
    harness.clock.advance(3_600_000);
  }
  expect((await certificateOf("ticking.example.test"))?.lastError).not.toBe("rate_limit_guard");
});

test("the guard purges reservations older than its window and keeps the newer ones", async () => {
  await openCloud();
  const { deps } = await lab();
  const now = harness.clock.now();
  await harness.db.insert(acmeIssuances).values([
    {
      registeredDomain: "purge.test",
      host: "old.purge.test",
      directoryUrl: "https://ca.test/dir",
      at: new Date(now.getTime() - 8 * 86_400_000),
    },
    {
      registeredDomain: "purge.test",
      host: "new.purge.test",
      directoryUrl: "https://ca.test/dir",
      at: new Date(now.getTime() - 6 * 86_400_000),
    },
  ]);
  await issueDueCertificates(deps, { sleep: noSleep });
  const left = await harness.db.select().from(acmeIssuances).where(eq(acmeIssuances.registeredDomain, "purge.test"));
  expect(left.map((row) => row.host)).toEqual(["new.purge.test"]);
});

test("the guard stops an issuance once the registered domain used its weekly quota", async () => {
  await openCloud();
  const { deps, primary } = await lab();
  await setSetting("cloud.vendorHostDomain", null);
  const world = await vendorWith();
  await srcHost(world.ctx, "next.quota.test");
  const at = harness.clock.now();
  await harness.db.insert(acmeIssuances).values(
    Array.from({ length: 40 }, (_, index) => ({
      registeredDomain: "quota.test",
      host: `h${index}.quota.test`,
      directoryUrl: primary.directoryUrl,
      at: new Date(at.getTime() - index * 60_000),
    })),
  );
  const orders = primary.orders.length;

  await issueDueCertificates(deps, { sleep: noSleep });

  expect(primary.orders.length).toBe(orders);
  const row = await certificateOf("next.quota.test");
  expect(row).toMatchObject({ status: "pending", lastError: "rate_limit_guard" });
  expect(row?.retryAfter && row.retryAfter > at).toBe(true);
});

test("a certificate renews in place in the window the authority suggests, replacing the old one", async () => {
  await openCloud();
  const { deps, primary } = await lab();
  await setSetting("cloud.vendorHostDomain", null);
  const world = await vendorWith();
  await srcHost(world.ctx, "renew.example.test");
  const now = harness.clock.now();
  primary.renewalWindow = {
    start: new Date(now.getTime() + 10 * 86_400_000),
    end: new Date(now.getTime() + 11 * 86_400_000),
  };
  await issueDueCertificates(deps, { sleep: noSleep });
  const first = await certificateOf("renew.example.test");
  expect(first?.renewAfter?.getTime()).toBe(now.getTime() + 10 * 86_400_000);

  harness.clock.advance(9 * 86_400_000);
  await issueDueCertificates(deps, { sleep: noSleep });
  expect((await certificateOf("renew.example.test"))?.certPem).toBe(first?.certPem ?? "");
  harness.clock.advance(2 * 86_400_000);
  await issueDueCertificates(deps, { sleep: noSleep });

  const renewed = await certificateOf("renew.example.test");
  expect(renewed?.id).toBe(first?.id ?? "");
  expect(renewed?.status).toBe("active");
  expect(renewed?.certPem).not.toBe(first?.certPem ?? "");
  expect(primary.orders.at(-1)?.replaces).toBeTruthy();
});

test("Powered by shows on the free plan in the store, the portal and the emails, and never on paid plans or self-hosted", async () => {
  await openCloud();
  const free = await vendorWith("dev");
  const paid = await vendorWith("starter");
  const brandAt = (slug: string) => harness.request(null, "GET", `http://${slug}.${HOST_DOMAIN}/v1/public/brand`);

  expect((await brandAt(free.slug)).json).toMatchObject({
    poweredBy: { label: "Powered by Marquekey", url: "https://marquekey.com" },
  });
  expect((await brandAt(paid.slug)).json).toMatchObject({ poweredBy: null });
  const footer = async (vendorId: string) =>
    layoutText({ brand: await brandOf(harness.db, vendorId, harness.clock.now()), locale: "es" }, "body");
  expect(await footer(free.vendorId)).toContain("https://marquekey.com");
  expect(await footer(paid.vendorId)).not.toContain("marquekey.com");

  await setSetting("instance.profile", "selfhosted");
  try {
    expect(await footer(free.vendorId)).not.toContain("marquekey.com");
  } finally {
    await setSetting("instance.profile", "cloud");
  }
});

test("custom domains need a plan with them and stop at its limit", async () => {
  await openCloud();
  const free = await vendorWith("dev");
  const paid = await vendorWith("starter");
  const owner = (vendorId: string) => ({ vendorId, mode: "live" as const, resellerId: null });
  const addHost = (world: { vendorId: string; ctx: FixtureContext }, host: string) =>
    harness.request(owner(world.vendorId), "POST", `/v1/products/${world.ctx.tenant.productId}/hosts`, { host });

  const refused = await addHost(free, "licenses.free.test");
  expect([refused.status, refused.json]).toMatchObject([409, { code: "custom_domains_not_in_plan" }]);
  expect((await addHost(paid, "one.paid.test")).status).toBe(201);
  expect((await addHost(paid, "two.paid.test")).status).toBe(201);
  const third = await addHost(paid, "three.paid.test");
  expect([third.status, third.json]).toMatchObject([409, { code: "plan_limit_reached" }]);
});
