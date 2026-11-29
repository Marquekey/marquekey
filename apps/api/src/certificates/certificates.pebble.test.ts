import { afterAll, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { createPrivateKey, X509Certificate } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { domainCertificates } from "@marquekey/db/cloud-domains";
import { vendorPlans } from "@marquekey/db/cloud-plans";
import { productHosts } from "@marquekey/db/product-hosts";
import { instanceSettings } from "@marquekey/db/settings";
import { createFixtureContext } from "@marquekey/db/testing/fixtures";
import { makeProduct } from "@marquekey/db/testing/products.factory";
import { makeVendor } from "@marquekey/db/testing/vendors.factory";
import { newId } from "@marquekey/platform/ids";
import { eq, sql } from "drizzle-orm";
import { planIdOfKey } from "../cloud-plans/cloud-plans.service.ts";
import { CLIENT_IP_HEADER } from "../infra/client-ip.ts";
import { createOutboundHttp } from "../infra/outbound-http.ts";
import { useHarness } from "../infra/testing.ts";
import { INTERNAL_HEADER, storeTlsAskSecret } from "../internal/internal.service.ts";
import { seedProfile } from "../profiles/profiles.service.ts";
import type { Dns01Publisher } from "./certificates.acme.ts";
import { createEdgeApp } from "./certificates.edge.ts";
import { issueDueCertificates } from "./certificates.issue.ts";
import { acmeAccountKeys } from "./certificates.service.ts";

const PEBBLE_DIRECTORY = "https://127.0.0.1:14000/dir";
const CHALLENGE_SERVER = "http://127.0.0.1:18055";
const HTTP01_PORT = 5002;
const DOCKER_HOST_ADDRESS = process.env.DEV_PEBBLE_HOST_IP ?? "192.168.65.254";
const SECRET = "p".repeat(48);
const EDGE_IP = "10.30.0.2";

async function pebbleRootOfTls(): Promise<string | null> {
  const directory = await mkdtemp(join(tmpdir(), "pebble-"));
  try {
    const container = `${process.env.DEV_COMPOSE_PROJECT ?? "marquekey-dev"}-pebble-1`;
    execFileSync("docker", ["cp", `${container}:/test/certs/pebble.minica.pem`, directory], { stdio: "ignore" });
    return await readFile(join(directory, "pebble.minica.pem"), "utf8");
  } catch {
    return null;
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

const tlsRoot = await pebbleRootOfTls();
const skip = tlsRoot === null;
if (skip) {
  console.warn("Pebble is not running: docker compose -f tools/dev/docker-compose.yml --profile edge up -d pebble");
}

const harness = useHarness("certificates_pebble");
const cleanups: (() => Promise<unknown>)[] = [];
afterAll(async () => {
  for (const cleanup of cleanups) {
    await cleanup().catch(() => undefined);
  }
});

const challengeServer = (path: string, body: unknown) =>
  fetch(`${CHALLENGE_SERVER}${path}`, { method: "POST", body: JSON.stringify(body) });

async function setSetting(key: string, value: unknown) {
  const stored = value === null ? sql`'null'::jsonb` : value;
  await harness.db
    .insert(instanceSettings)
    .values({ key, value: stored, updatedAt: harness.clock.now() })
    .onConflictDoUpdate({ target: instanceSettings.key, set: { value: stored } });
}

function pebbleDeps() {
  const outbound = createOutboundHttp({
    resolve: async () => [],
    isAllowed: () => true,
    connectTo: (host, port) => ({ host, port }),
    plainHttpAllowlist: new Set(),
    ca: tlsRoot ?? "",
    limits: async () => ({ timeoutMs: 15_000, maxBytes: 1024 * 1024, maxRedirects: 0 }),
  });
  return { ...harness.deps, outbound };
}

async function openCloud(vendorHostDomain: string | null) {
  harness.clock.set(new Date());
  await seedProfile(harness.deps, "cloud");
  await setSetting("tls.acme.directoryUrl", PEBBLE_DIRECTORY);
  await setSetting("cloud.vendorHostDomain", vendorHostDomain);
  await setSetting("cloud.edge.allowedCidrs", ["10.30.0.0/16"]);
  await storeTlsAskSecret(harness.deps, SECRET);
  await harness.db.delete(domainCertificates);
  await harness.db.delete(productHosts);
}

async function servedPem(host: string) {
  const response = await createEdgeApp(harness.apiDeps).request(
    `/internal/tls/certificate?server_name=${encodeURIComponent(host)}`,
    { headers: { [CLIENT_IP_HEADER]: EDGE_IP, [INTERNAL_HEADER]: SECRET } },
  );
  expect(response.status).toBe(200);
  return response.text();
}

test.skipIf(skip)(
  "Pebble issues the certificate of a vendor host with the HTTP-01 challenge answered by the API",
  async () => {
    await openCloud(null);
    const host = `licenses-${crypto.randomUUID().slice(0, 8)}.pebble.example.com`;
    const ctx = createFixtureContext(harness.sql, { seed: `pebble:${host}`, tenant: { mode: "live" } });
    await makeVendor(ctx);
    await makeProduct(ctx);
    const planId = await harness.db.transaction((tx) => planIdOfKey(tx, "starter"));
    await harness.db
      .insert(vendorPlans)
      .values({ vendorId: ctx.tenant.vendorId, planId: planId ?? "", assignedBy: "operator" });
    await harness.db.insert(productHosts).values({
      id: newId("host_", harness.clock.now()),
      vendorId: ctx.tenant.vendorId,
      productId: ctx.tenant.productId,
      host,
      source: "txt",
      verificationToken: "token",
      verifiedAt: harness.clock.now(),
    });
    const edge = createServer((request, response) => {
      Promise.resolve(harness.app.request(request.url ?? "/", { headers: { host: request.headers.host ?? "" } }))
        .then(async (answer) => response.writeHead(answer.status).end(await answer.text()))
        .catch(() => response.writeHead(502).end());
    });
    edge.listen(HTTP01_PORT, "0.0.0.0");
    await once(edge, "listening");
    cleanups.push(async () => edge.close());
    expect((await challengeServer("/set-default-ipv6", { ip: "" })).status).toBe(200);
    expect((await challengeServer("/add-a", { host: `${host}.`, addresses: [DOCKER_HOST_ADDRESS] })).status).toBe(200);
    cleanups.push(() => challengeServer("/clear-a", { host: `${host}.` }));

    await issueDueCertificates(pebbleDeps(), {
      sleep: (ms) => new Promise((resolve) => setTimeout(resolve, Math.min(ms, 250))),
    });

    const [row] = await harness.db.select().from(domainCertificates).where(eq(domainCertificates.host, host));
    expect(row?.status, row?.lastError ?? "").toBe("active");
    expect(row?.issuerCa).toBe(PEBBLE_DIRECTORY);
    const pem = await servedPem(host);
    const leaf = new X509Certificate(pem);
    expect(leaf.subjectAltName).toBe(`DNS:${host}`);
    expect(leaf.publicKey.asymmetricKeyDetails?.namedCurve).toBe("secp384r1");
    expect(leaf.checkPrivateKey(createPrivateKey(pem))).toBe(true);
    const account = await crypto.subtle.exportKey("jwk", (await acmeAccountKeys(harness.deps)).publicKey);
    expect(account.crv).toBe("P-384");
    expect(row?.renewAfter && row.notAfter && row.renewAfter < row.notAfter).toBe(true);
  },
  60_000,
);

test.skipIf(skip)(
  "Pebble issues the platform wildcard with the DNS-01 challenge published in a fake DNS",
  async () => {
    const domain = `v${crypto.randomUUID().slice(0, 8)}.pebble.example.com`;
    await openCloud(domain);
    const ctx = createFixtureContext(harness.sql, { seed: `pebble:${domain}`, tenant: { mode: "live" } });
    await makeVendor(ctx, { slug: "acmeco" });
    const dns01: Dns01Publisher = {
      publishTxt: async (name, value) => {
        const response = await challengeServer("/set-txt", { host: `${name}.`, value });
        expect(response.status).toBe(200);
      },
      clearTxt: async (name) => {
        await challengeServer("/clear-txt", { host: `${name}.` });
      },
    };

    await issueDueCertificates(pebbleDeps(), {
      sleep: (ms) => new Promise((resolve) => setTimeout(resolve, Math.min(ms, 250))),
      dns01,
    });

    const [row] = await harness.db
      .select()
      .from(domainCertificates)
      .where(eq(domainCertificates.host, `*.${domain}`));
    expect(row?.status, row?.lastError ?? "").toBe("active");
    expect(row?.keyEnc?.startsWith("v2.")).toBe(true);
    const pem = await servedPem(`acmeco.${domain}`);
    const leaf = new X509Certificate(pem);
    expect(leaf.subjectAltName).toBe(`DNS:*.${domain}`);
    expect(leaf.checkPrivateKey(createPrivateKey(pem))).toBe(true);
  },
  60_000,
);
