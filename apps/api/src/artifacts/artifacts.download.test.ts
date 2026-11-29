import { afterEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { artifactDownloads, artifactFiles, artifactStorage, artifacts } from "@marquekey/db/artifacts";
import { events } from "@marquekey/db/events";
import { resellers } from "@marquekey/db/resellers";
import { instanceSettings, vendorSettings } from "@marquekey/db/settings";
import { storeSettings } from "@marquekey/db/store-settings";
import { makeActivation } from "@marquekey/db/testing/activations.factory";
import { makeArtifact, makeArtifactFile } from "@marquekey/db/testing/artifacts.factory";
import { makeCustomer } from "@marquekey/db/testing/customers.factory";
import { fixtureId, seededRandom } from "@marquekey/db/testing/fixtures";
import { makeLicense } from "@marquekey/db/testing/licenses.factory";
import { makePlan } from "@marquekey/db/testing/plans.factory";
import { makeReseller } from "@marquekey/db/testing/resellers.factory";
import { issuerCertificates } from "@marquekey/db/trust";
import { formatBundle, parseBundle, signInstanceRequest } from "@marquekey/format/sign";
import { verifyArtifactManifestBundle } from "@marquekey/format/verify";
import { numericDate, SECONDS } from "@marquekey/platform/time";
import { and, eq } from "drizzle-orm";
import { activationFixtures, newInstance } from "../activations/testing/activations.fixtures.ts";
import { AUTHZ_MATRIX } from "../infra/authz.registry.ts";
import { CLIENT_IP_HEADER } from "../infra/client-ip.ts";
import type { Deps } from "../infra/context.ts";
import { ROUTE_MODULES } from "../infra/routes.registry.ts";
import { type TestPrincipal, useHarness } from "../infra/testing.ts";
import { type MarquekeyIssuer, startMarquekeyIssuer } from "../license/license.test-lab.ts";
import { publicShop } from "../links/testing/links.fixtures.ts";
import { keyedLicense, offlineShop, portalCall } from "../portal/testing/portal.fixtures.ts";
import { newBuyer } from "../stripe-events/testing/stripe-events.fixtures.ts";
import { instanceDownload, latestInstanceArtifact, listInstanceArtifacts, upgradeUrlOf } from "./artifacts.download.ts";
import { resignDueManifests } from "./artifacts.manifest.ts";
import { artifactStorageAad, signLocalUrl, statLocal } from "./artifacts.storage.ts";

const PUBLIC_URL = "https://marquekey.test";
const harness = useHarness("artifacts_download");
const fixtures = activationFixtures(harness);
const random = seededRandom("artifacts_download");
const PUBLISHED_AT = new Date("2026-01-01T00:00:00Z");
let marquekeyIssuers: MarquekeyIssuer[] = [];

afterEach(async () => {
  await Promise.all(marquekeyIssuers.map((issuer) => issuer.close()));
  marquekeyIssuers = [];
});

interface FileBody {
  id: string;
  upload: { url: string };
}

interface Owner {
  owner: TestPrincipal;
  scope: { productId: string };
}

const bytes = (text: string) => new TextEncoder().encode(text);
const sha = (data: Uint8Array) => createHash("sha256").update(data).digest("hex");
let versions = 0;

async function upload(owner: TestPrincipal, file: FileBody, data: Uint8Array) {
  const path = new URL(file.upload.url).pathname;
  const response = await harness.app.request(`https://marquekey.test${path}`, {
    method: "PUT",
    headers: {
      ...(await harness.credentialHeaders(owner)),
      [CLIENT_IP_HEADER]: "203.0.113.10",
      "content-type": "application/octet-stream",
    },
    body: data as BodyInit,
  });
  expect(response.status).toBe(200);
}

async function addFile(owner: TestPrincipal, releaseId: string, data: Uint8Array, extra: Record<string, unknown> = {}) {
  const created = await harness.request(owner, "POST", `/v1/artifacts/${releaseId}/files`, {
    platform: "linux-amd64",
    filename: "app-linux-amd64.tar.gz",
    size: data.length,
    sha256: sha(data),
    ...extra,
  });
  expect(created.status).toBe(201);
  const file = created.json as FileBody;
  await upload(owner, file, data);
  return file;
}

async function draft(setup: Owner, extra: Record<string, unknown> = {}) {
  const created = await harness.request(setup.owner, "POST", "/v1/artifacts", {
    productId: setup.scope.productId,
    name: "App",
    slug: "app",
    version: `1.${versions++}.0`,
    ...extra,
  });
  expect(created.status).toBe(201);
  return (created.json as { id: string }).id;
}

async function release(setup: Owner, extra: Record<string, unknown> = {}, data = bytes("the release")) {
  const id = await draft(setup, extra);
  const file = await addFile(setup.owner, id, data);
  const published = await harness.request(setup.owner, "POST", `/v1/artifacts/${id}/publish`);
  expect(published.status).toBe(200);
  return { id, fileId: file.id, data };
}

async function stored(id: string) {
  const [row] = await harness.db.select().from(artifacts).where(eq(artifacts.id, id));
  if (!row) {
    throw new Error("the release is gone");
  }
  return row;
}

type Licensed = Awaited<ReturnType<typeof fixtures.licensed>>;
type Instance = Awaited<ReturnType<typeof newInstance>>;

async function licensed(input: Parameters<typeof fixtures.licensed>[0] = {}) {
  const setup = await fixtures.licensed(input);
  const instance = await newInstance();
  const request = await fixtures.activationRequest(setup, instance);
  const activated = await harness.request(null, "POST", "/v1/instance/activate", { request: request.token });
  expect(activated.status).toBe(201);
  return { setup, instance };
}

type Client = Pick<typeof harness, "request">;

async function signed(
  setup: Licensed,
  instance: Instance,
  method: "GET" | "POST",
  path: string,
  client: Client = harness,
) {
  const body = method === "POST" ? {} : undefined;
  const headers = await signInstanceRequest({
    method,
    url: `${PUBLIC_URL}${path}`,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    license: setup.license.id,
    epoch: 0,
    jwk: instance.key.jwk,
    privateKey: instance.key.signingKey,
    now: numericDate(harness.clock.now()),
  });
  return client.request(null, method, path, body, { headers });
}

function claimsOf(bundle: string) {
  const { leaf } = parseBundle(bundle, "artifact-manifest+jwt");
  return JSON.parse(Buffer.from(leaf.split(".")[1] ?? "", "base64url").toString()) as {
    iss: string;
    sub: string;
    name: string;
    pub: number;
    iat: number;
    exp: number;
    files: { path: string; platform: string; sha256: string; size: number }[];
  };
}

test("publishing signs a manifest with the slug as name and the publication date as pub", async () => {
  const setup = await fixtures.licensed();
  const { id, data } = await release(setup, { slug: "cli" });
  const { manifests, publishedAt } = await stored(id);
  const bundle = manifests.vendor ?? "";
  const claims = claimsOf(bundle);
  expect(claims).toMatchObject({
    sub: id,
    name: "cli",
    pub: numericDate(publishedAt as Date),
    files: [{ path: "app-linux-amd64.tar.gz", platform: "linux-amd64", size: data.length, sha256: sha(data) }],
  });
  expect(claims.exp - claims.iat).toBe(30 * SECONDS.day);
  const verified = await verifyArtifactManifestBundle(bundle, {
    product: setup.scope.productId,
    roots: [setup.publicKey],
    now: numericDate(harness.clock.now()),
    memory: { maxIat: 0, maxIatBySub: {}, recentReqs: [] },
  });
  expect(verified.state.result).toBe("valid");
});

test("a sha256 changed in the manifest does not verify", async () => {
  const setup = await fixtures.licensed();
  const { id } = await release(setup);
  const bundle = (await stored(id)).manifests.vendor ?? "";
  const parts = parseBundle(bundle, "artifact-manifest+jwt");
  const [header, payload, signature] = parts.leaf.split(".") as [string, string, string];
  const claims = JSON.parse(Buffer.from(payload, "base64url").toString()) as { files: { sha256: string }[] };
  claims.files[0] = { ...claims.files[0], sha256: "0".repeat(64) };
  const altered = `${header}.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.${signature}`;
  await expect(
    verifyArtifactManifestBundle(formatBundle({ ...parts, leaf: altered }), {
      product: setup.scope.productId,
      roots: [setup.publicKey],
      now: numericDate(harness.clock.now()),
      memory: { maxIat: 0, maxIatBySub: {}, recentReqs: [] },
    }),
  ).rejects.toMatchObject({ code: "bad_signature" });
});

test("an issuer certificate without artifact.sign cannot publish", async () => {
  const setup = await fixtures.licensed();
  const rows = await harness.db
    .select()
    .from(issuerCertificates)
    .where(eq(issuerCertificates.productId, setup.scope.productId));
  for (const row of rows) {
    const ceiling = { ...(row.ceiling as Record<string, unknown>), cap: ["license.issue"] };
    await harness.db.update(issuerCertificates).set({ ceiling }).where(eq(issuerCertificates.id, row.id));
  }
  const id = await draft(setup);
  await addFile(setup.owner, id, bytes("data"));
  const published = await harness.request(setup.owner, "POST", `/v1/artifacts/${id}/publish`);
  expect(published.status).toBe(409);
  expect(published.json).toMatchObject({ code: "issuer_capability_missing" });
  expect((await stored(id)).status).toBe("draft");
});

test("adding a file to a published release signs again with the same pub", async () => {
  const setup = await fixtures.licensed();
  const { id } = await release(setup);
  const before = claimsOf((await stored(id)).manifests.vendor ?? "");
  harness.clock.advance(SECONDS.day * 1000);
  await addFile(setup.owner, id, bytes("for arm"), { platform: "linux-arm64", filename: "app-linux-arm64.tar.gz" });
  const after = claimsOf((await stored(id)).manifests.vendor ?? "");
  expect(after.pub).toBe(before.pub);
  expect(after.iat).toBeGreaterThan(before.iat);
  expect(after.files.map((file) => file.platform)).toEqual(["linux-amd64", "linux-arm64"]);
});

test("a file name shared by two platforms is refused because the manifest paths must be unique", async () => {
  const setup = await fixtures.licensed();
  const id = await draft(setup);
  await addFile(setup.owner, id, bytes("one"));
  const twin = await harness.request(setup.owner, "POST", `/v1/artifacts/${id}/files`, {
    platform: "linux-arm64",
    filename: "APP-linux-amd64.tar.gz",
    size: 3,
    sha256: sha(bytes("two")),
  });
  expect(twin.status).toBe(409);
  expect(twin.json).toMatchObject({ code: "artifact_file_exists" });
});

test("names the format cannot sign are refused when they are created", async () => {
  const setup = await fixtures.licensed();
  const channel = await harness.request(setup.owner, "POST", "/v1/artifacts", {
    productId: setup.scope.productId,
    name: "App",
    slug: "app",
    channel: "beta.1",
    version: "1.0.0",
  });
  expect(channel.status).toBe(400);
  const id = await draft(setup);
  const file = await harness.request(setup.owner, "POST", `/v1/artifacts/${id}/files`, {
    platform: "any",
    filename: "app setup.exe",
    size: 3,
    sha256: sha(bytes("one")),
  });
  expect(file.status).toBe(400);
});

test("each variant has its own manifest and a client sees only its own", async () => {
  const { setup, instance } = await licensed();
  const reseller = await makeReseller(setup.ctx, { topology: "tenant" });
  const other = await makeReseller(setup.ctx, { topology: "tenant" });
  const id = await draft(setup);
  const shared = await addFile(setup.owner, id, bytes("vendor amd64"));
  const arm = await addFile(setup.owner, id, bytes("vendor arm64"), {
    platform: "linux-arm64",
    filename: "app-linux-arm64.tar.gz",
  });
  const own = await addFile(setup.owner, id, bytes("reseller arm64"), {
    platform: "linux-arm64",
    filename: "app-linux-arm64.tar.gz",
    resellerId: reseller.id,
  });
  await addFile(setup.owner, id, bytes("other amd64"), { resellerId: other.id });
  expect((await harness.request(setup.owner, "POST", `/v1/artifacts/${id}/publish`)).status).toBe(200);
  const { manifests } = await stored(id);
  expect(Object.keys(manifests).sort()).toEqual([other.id, reseller.id, "vendor"].sort());
  const hashes = (variant: string) =>
    claimsOf(manifests[variant] ?? "")
      .files.map((file) => file.sha256)
      .sort();
  expect(hashes("vendor")).toEqual([sha(bytes("vendor amd64")), sha(bytes("vendor arm64"))].sort());
  expect(hashes(reseller.id)).toEqual([sha(bytes("vendor amd64")), sha(bytes("reseller arm64"))].sort());

  const answer = await signed(setup, instance, "GET", "/v1/instance/artifacts/latest?slug=app");
  expect((answer.json as { files: { fileId: string }[] }).files.map((file) => file.fileId).sort()).toEqual(
    [shared.id, arm.id].sort(),
  );
  const plan = await makePlan(setup.ctx, { resellerId: reseller.id });
  const customer = await makeCustomer(setup.ctx, { resellerId: reseller.id, resellerProductId: setup.scope.productId });
  const license = await makeLicense(setup.ctx, { plan, customer, resellerId: reseller.id });
  const activation = await makeActivation(setup.ctx, { license });
  const client = {
    activationId: activation.id,
    vendorId: setup.scope.vendorId,
    productId: setup.scope.productId,
    mode: setup.scope.mode,
    licenseId: license.id,
    instanceJkt: activation.instanceJkt,
    epoch: activation.epoch ?? 0,
    signedAt: harness.clock.now(),
    fingerprint: "fingerprint",
  };
  const origin = { host: "unknown.test", hostname: "unknown.test" };
  const release = await latestInstanceArtifact(harness.deps, client, { slug: "app" }, origin);
  expect(release.manifest).toBe(manifests[reseller.id] ?? "");
  expect(release.files.map((file) => String(file.fileId)).sort()).toEqual([shared.id, own.id].sort());
  await expect(
    instanceDownload(harness.deps, client, { fileId: arm.id, ip: "203.0.113.10", origin }),
  ).rejects.toMatchObject({ code: "not_found" });
});

test("the resign job signs the files of a release kept in S3 and leaves their rows as they are", async () => {
  const setup = await fixtures.licensed();
  const { id, fileId } = await release(setup);
  await harness.db.update(artifactFiles).set({ storage: "s3" }).where(eq(artifactFiles.id, fileId));
  const before = claimsOf((await stored(id)).manifests.vendor ?? "");
  harness.clock.advance(16 * SECONDS.day * 1000);
  await resignDueManifests(harness.deps);
  const renewed = claimsOf((await stored(id)).manifests.vendor ?? "");
  expect(renewed.exp).toBeGreaterThan(before.exp);
  expect(renewed.files).toEqual(before.files);
});

test("the resign job keeps pub, follows the rotation and leaves withdrawn releases alone", async () => {
  const setup = await fixtures.licensed();
  const kept = await release(setup);
  const withdrawn = await release(setup);
  expect((await harness.request(setup.owner, "POST", `/v1/artifacts/${withdrawn.id}/yank`, {})).status).toBe(200);
  const withdrawnBefore = (await stored(withdrawn.id)).manifests;
  const before = claimsOf((await stored(kept.id)).manifests.vendor ?? "");

  await resignDueManifests(harness.deps);
  expect(claimsOf((await stored(kept.id)).manifests.vendor ?? "").iat).toBe(before.iat);
  harness.clock.advance(16 * SECONDS.day * 1000);
  await resignDueManifests(harness.deps);
  const renewed = claimsOf((await stored(kept.id)).manifests.vendor ?? "");
  expect(renewed).toMatchObject({ pub: before.pub, iss: before.iss });
  expect(renewed.exp).toBeGreaterThan(before.exp);
  expect((await stored(withdrawn.id)).manifests).toEqual(withdrawnBefore);

  const rotated = await harness.request(setup.owner, "POST", `${setup.path}/issuers/rotate`);
  expect(rotated.status).toBe(200);
  await resignDueManifests(harness.deps);
  const moved = claimsOf((await stored(kept.id)).manifests.vendor ?? "");
  expect(moved.iss).not.toBe(before.iss);
  expect(moved.pub).toBe(before.pub);
});

test("the instance gets a signed URL, the download is recorded and the URL serves the file with safe headers", async () => {
  const { setup, instance } = await licensed();
  const { fileId, data } = await release(setup);
  const answer = await signed(setup, instance, "POST", `/v1/instance/artifacts/${fileId}/download`);
  expect(answer.status).toBe(200);
  const { url, expiresAt } = answer.json as { url: string; expiresAt: string };
  expect(new Date(expiresAt).getTime() - harness.clock.now().getTime()).toBe(300_000);
  const [logged] = await harness.db
    .select()
    .from(artifactDownloads)
    .where(eq(artifactDownloads.artifactFileId, fileId));
  expect(logged).toMatchObject({ via: "instance", licenseId: setup.license.id });
  expect(url).toContain(`dl=${logged?.id}`);
  expect(url).not.toContain(setup.license.id);
  const [event] = await harness.db
    .select()
    .from(events)
    .where(and(eq(events.action, "artifact.downloaded"), eq(events.licenseId, setup.license.id)));
  expect(event).toMatchObject({
    actorType: "instance",
    actorId: instance.jkt,
    productId: setup.scope.productId,
    mode: setup.scope.mode,
  });
  expect(event?.data).toMatchObject({ downloadId: logged?.id, fileId, via: "instance" });

  const served = await harness.app.request(url);
  expect(served.status).toBe(200);
  expect(new Uint8Array(await served.arrayBuffer())).toEqual(data);
  expect(served.headers.get("content-disposition")).toStartWith("attachment;");
  expect(served.headers.get("x-content-type-options")).toBe("nosniff");
  expect(served.headers.get("content-security-policy")).toBe("default-src 'none'; frame-ancestors 'none'");
  expect(served.headers.get("x-frame-options")).toBe("DENY");
});

test("a local URL expires and does not serve another file or another vendor", async () => {
  const { setup, instance } = await licensed();
  const first = await release(setup);
  const second = await release(setup);
  const { url } = (await signed(setup, instance, "POST", `/v1/instance/artifacts/${first.fileId}/download`)).json as {
    url: string;
  };
  const other = new URL(url);
  other.pathname = `/v1/artifact-files/${second.fileId}/content`;
  expect((await harness.app.request(other.toString())).status).toBe(401);
  const foreign = new URL(url);
  foreign.searchParams.set("v", `ven_${"0".repeat(26)}`);
  expect((await harness.app.request(foreign.toString())).status).toBe(401);
  const stale = signLocalUrl(harness.deps.config.MARQUEKEY_KEK, harness.deps.config.MARQUEKEY_PUBLIC_URL, {
    fileId: first.fileId,
    vendorId: setup.scope.vendorId,
    downloadId: new URL(url).searchParams.get("dl") ?? "",
    expiresAt: harness.clock.now(),
  });
  expect((await harness.app.request(stale)).status).toBe(401);
  harness.clock.advance(301_000);
  expect((await harness.app.request(url)).status).toBe(401);
});

test("the download rate limit counts per license", async () => {
  const { setup, instance } = await licensed();
  const { fileId } = await release(setup);
  await harness.db
    .insert(vendorSettings)
    .values({ vendorId: setup.scope.vendorId, key: "artifacts.downloadsPerLicensePerHour", value: 1 });
  const path = `/v1/instance/artifacts/${fileId}/download`;
  expect((await signed(setup, instance, "POST", path)).status).toBe(200);
  const limited = await signed(setup, instance, "POST", path);
  expect(limited.status).toBe(429);
  const rows = await harness.db.select().from(artifactDownloads).where(eq(artifactDownloads.artifactFileId, fileId));
  expect(rows).toHaveLength(1);
});

test.each([
  ["suspended", "manual"],
  ["revoked", null],
] as const)("a %s license never downloads", async (status, reason) => {
  const { setup, instance } = await licensed();
  const { fileId } = await release(setup);
  await harness.sql`update licenses set status = ${status}, suspension_reason = ${reason} where id = ${setup.license.id}`;
  const answer = await signed(setup, instance, "POST", `/v1/instance/artifacts/${fileId}/download`);
  expect(answer.status).toBe(403);
  expect(answer.json).toMatchObject({ code: "artifact_not_licensed" });
});

test("grace and expired follow contract_ends_at and the rule of the release", async () => {
  const now = new Date(harness.clock.now().getTime());
  const { setup, instance } = await licensed({
    license: { term: "fixed", contractEndsAt: new Date(now.getTime() + 10 * SECONDS.day * 1000) },
  });
  const onlyValid = await release(setup, { access: { states: ["valid"] } });
  const open = await release(setup, { access: { states: ["valid", "grace"] } });
  const path = (fileId: string) => `/v1/instance/artifacts/${fileId}/download`;
  harness.clock.advance(11 * SECONDS.day * 1000);
  const late = await signed(setup, instance, "POST", path(onlyValid.fileId));
  expect(late.status).toBe(403);
  expect(late.json).toMatchObject({ missing: "state" });
  expect((await signed(setup, instance, "POST", path(open.fileId))).status).toBe(200);
});

test("the latest answers the newest allowed release, skips the withdrawn one and names the missing rule", async () => {
  const { setup, instance } = await licensed();
  const latest = () => signed(setup, instance, "GET", "/v1/instance/artifacts/latest?slug=app");
  expect((await latest()).status).toBe(404);
  const old = await release(setup);
  harness.clock.advance(1000);
  const fresh = await release(setup);
  expect(await latest()).toMatchObject({ status: 200, json: { files: [{ fileId: fresh.fileId }] } });
  expect((await harness.request(setup.owner, "POST", `/v1/artifacts/${fresh.id}/yank`, {})).status).toBe(200);
  expect(await latest()).toMatchObject({ status: 200, json: { files: [{ fileId: old.fileId }] } });
  const withdrawn = await signed(setup, instance, "POST", `/v1/instance/artifacts/${fresh.fileId}/download`);
  expect(withdrawn.status).toBe(410);
  expect(
    (
      await harness.request(setup.owner, "PATCH", `/v1/artifacts/${old.id}`, {
        access: { states: ["valid"], plans: ["plan_01JC0B8Y2N4X8Z3D5F6G7H8J9K"] },
      })
    ).status,
  ).toBe(200);
  const denied = await latest();
  expect(denied.status).toBe(403);
  expect(denied.json).toMatchObject({ code: "artifact_not_licensed", missing: "plan", upgradeUrl: null });
});

test("the upgrade link of a refused download comes from the store of the host", async () => {
  const shop = await publicShop(harness, `ven_${"2".repeat(26)}`, { storeEnabled: true, checkoutEnabled: true });
  const scope = { vendorId: shop.owner.vendorId, productId: shop.productId, mode: "test" as const };
  const origin = { host: shop.host, hostname: shop.host };
  expect(await upgradeUrlOf(harness.deps, origin, scope)).toBe(`http://${shop.host}/test/${shop.slug}/buy`);
  expect(await upgradeUrlOf(harness.deps, { host: "x.test", hostname: "x.test" }, scope)).toBeNull();
});

test("a public channel serves its manifest and file without a license, by mode and limited by IP", async () => {
  const shop = await publicShop(harness, `ven_${"1".repeat(26)}`);
  const owner = shop.owner as TestPrincipal;
  const setup = { owner, scope: { productId: shop.productId } };
  const open = await release(setup, { access: { states: ["valid"], public: true } });
  const closed = await release(setup, { slug: "closed" });
  const manifest = `/v1/public/products/${shop.slug}/artifacts/manifest`;
  expect((await shop.get(`${manifest}?channel=stable&mode=test`)).status).toBe(400);
  const answer = await shop.get(`${manifest}?artifact=app&mode=test`);
  expect(answer.status).toBe(200);
  expect(answer.json).toMatchObject({ files: [{ fileId: open.fileId }] });
  expect((await shop.get(`${manifest}?artifact=closed&mode=test`)).status).toBe(404);
  const download = (fileId: string) => `/v1/public/products/${shop.slug}/artifact-files/${fileId}/download?mode=test`;
  expect((await shop.post(download(open.fileId), {})).status).toBe(200);
  expect((await shop.post(download(closed.fileId), {})).status).toBe(404);
  const [logged] = await harness.db
    .select()
    .from(artifactDownloads)
    .where(and(eq(artifactDownloads.artifactFileId, open.fileId), eq(artifactDownloads.via, "public")));
  expect(logged?.licenseId).toBeNull();

  await harness.db.insert(instanceSettings).values({ key: "artifacts.publicPerIpPerMinute", value: 1 });
  harness.clock.advance(60_000);
  expect((await shop.get(`${manifest}?artifact=app&mode=test`)).status).toBe(200);
  expect((await shop.get(`${manifest}?artifact=app&mode=test`)).status).toBe(429);
  await harness.db.delete(instanceSettings).where(eq(instanceSettings.key, "artifacts.publicPerIpPerMinute"));
});

test("the vendor API records a download with no license", async () => {
  const setup = await fixtures.licensed();
  const { fileId } = await release(setup);
  const answer = await harness.request(setup.owner, "POST", `/v1/artifact-files/${fileId}/download`, {});
  expect(answer.status).toBe(200);
  const [logged] = await harness.db
    .select()
    .from(artifactDownloads)
    .where(eq(artifactDownloads.artifactFileId, fileId));
  expect(logged).toMatchObject({ via: "api", licenseId: null });
});

test("a signed URL for the vendor is a read: a viewer gets it and sales does not", async () => {
  const setup = await fixtures.licensed();
  const { fileId } = await release(setup);
  const path = `/v1/artifact-files/${fileId}/download`;
  expect((await harness.request({ ...setup.owner, role: "viewer" }, "POST", path, {})).status).toBe(200);
  expect((await harness.request({ ...setup.owner, role: "sales" }, "POST", path, {})).status).toBe(403);
});

test("the vendor API refuses the license of a reseller it does not see and records nothing", async () => {
  const setup = await fixtures.licensed();
  const { fileId } = await release(setup);
  const hidden = await makeReseller(setup.ctx, { topology: "tenant", vendorAccess: "aggregate" });
  const open = await makeReseller(setup.ctx, { topology: "tenant", vendorAccess: "full" });
  const hiddenLicense = await resellerLicense(setup, hidden.id);
  const openLicense = await resellerLicense(setup, open.id);
  const download = (licenseId: string) =>
    harness.request(setup.owner, "POST", `/v1/artifact-files/${fileId}/download`, { licenseId });

  expect((await harness.request(setup.owner, "GET", `/v1/licenses/${hiddenLicense}`)).status).toBe(404);
  expect((await download(hiddenLicense)).status).toBe(404);
  expect((await download(fixtureId(random, "lic_"))).status).toBe(404);
  const refused = await harness.db.select().from(artifactDownloads).where(eq(artifactDownloads.artifactFileId, fileId));
  expect(refused).toEqual([]);
  const feed = await harness.db
    .select()
    .from(events)
    .where(and(eq(events.action, "artifact.downloaded"), eq(events.resellerId, hidden.id)));
  expect(feed).toEqual([]);

  expect((await download(openLicense)).status).toBe(200);
  const [logged] = await harness.db
    .select()
    .from(artifactDownloads)
    .where(eq(artifactDownloads.artifactFileId, fileId));
  expect(logged).toMatchObject({ via: "api", licenseId: openLicense });
});

test("a local file keeps serving after the vendor moves to S3, and an unverified S3 file answers 503", async () => {
  const setup = await fixtures.licensed();
  const { fileId } = await release(setup);
  await harness.db.insert(artifactStorage).values({
    vendorId: setup.scope.vendorId,
    kind: "s3",
    config: { region: "us-east-1", bucket: "releases" },
    credentialsEnc: await harness.deps.secrets.seal(
      harness.db,
      { vendorId: setup.scope.vendorId },
      JSON.stringify({ accessKeyId: "AKIAEXAMPLE", secretAccessKey: "example-secret-access-key" }),
      artifactStorageAad(setup.scope.vendorId),
    ),
  });
  const path = `/v1/artifact-files/${fileId}/download`;
  const local = await harness.request(setup.owner, "POST", path, {});
  expect(local.status).toBe(200);
  expect((local.json as { url: string }).url).toContain("/content?");
  await harness.db.update(artifactFiles).set({ storage: "s3" }).where(eq(artifactFiles.id, fileId));
  const remote = await harness.request(setup.owner, "POST", path, {});
  expect(remote.status).toBe(503);
  expect(remote.json).toMatchObject({ code: "artifact_storage_unavailable" });
});

test("purging removes the objects of a withdrawn release and keeps its rows", async () => {
  const setup = await fixtures.licensed();
  const { id, fileId } = await release(setup);
  const purge = () => harness.request(setup.owner, "POST", `/v1/artifacts/${id}/purge`);
  expect((await purge()).status).toBe(409);
  expect((await harness.request(setup.owner, "POST", `/v1/artifacts/${id}/yank`, {})).status).toBe(200);
  const purged = await purge();
  expect(purged.status).toBe(200);
  const [file] = await harness.db.select().from(artifactFiles).where(eq(artifactFiles.id, fileId));
  expect(file?.purgedAt).not.toBeNull();
  const logged = await harness.db.select().from(events).where(eq(events.action, "artifact.purged"));
  expect(logged.length).toBeGreaterThan(0);
  expect(await statLocal(harness.deps, setup.scope.vendorId, file?.storageKey ?? "")).toBeNull();
});

async function lockedApp() {
  const marquekey = await startMarquekeyIssuer(harness.clock.now);
  marquekeyIssuers.push(marquekey);
  const deps: Deps = { ...harness.deps, marquekeyPublicKeys: [marquekey.publicKey] };
  return { deps, app: harness.withRoutes(ROUTE_MODULES, AUTHZ_MATRIX, deps) };
}

test("without distribution.artifacts only public channels are served and nothing is deleted", async () => {
  const { setup, instance } = await licensed();
  const closed = await release(setup, { slug: "closed" });
  const open = await release(setup, { slug: "open", access: { public: true } });
  const { app } = await lockedApp();
  const path = (fileId: string) => `/v1/instance/artifacts/${fileId}/download`;

  const refused = await signed(setup, instance, "POST", path(closed.fileId), app);
  expect(refused.status).toBe(403);
  expect(refused.json).toMatchObject({ code: "feature_not_licensed", capability: "distribution.artifacts" });
  const hidden = await signed(setup, instance, "GET", "/v1/instance/artifacts/latest?slug=closed", app);
  expect(hidden.status).toBe(403);
  expect(hidden.json).toMatchObject({ code: "artifact_not_licensed", missing: "license" });
  expect((await signed(setup, instance, "POST", path(open.fileId), app)).status).toBe(200);
  const listed = await signed(setup, instance, "GET", "/v1/instance/artifacts", app);
  const data = (listed.json as { data: { files: { fileId: string }[] }[] }).data;
  expect(data.flatMap(({ files }) => files.map((file) => file.fileId))).toEqual([open.fileId]);

  const write = await app.request(setup.owner, "POST", "/v1/artifacts", {
    productId: setup.scope.productId,
    name: "New",
    slug: "new",
    version: "1.0.0",
  });
  expect(write.json).toMatchObject({ code: "feature_not_licensed", capability: "distribution.artifacts" });
  const vendorPath = (fileId: string) => `/v1/artifact-files/${fileId}/download`;
  const vendorRefused = await app.request(setup.owner, "POST", vendorPath(closed.fileId), {});
  expect(vendorRefused.status).toBe(403);
  expect(vendorRefused.json).toMatchObject({ code: "feature_not_licensed", capability: "distribution.artifacts" });
  expect((await app.request(setup.owner, "POST", vendorPath(open.fileId), {})).status).toBe(200);
  expect((await stored(closed.id)).status).toBe("published");
  expect((await stored(closed.id)).manifests.vendor).toBeString();
});

test("the resign job stops without the license and resumes with it", async () => {
  const setup = await fixtures.licensed();
  const { id } = await release(setup);
  const { deps } = await lockedApp();
  const before = await stored(id);
  harness.clock.advance(16 * SECONDS.day * 1000);
  expect(await resignDueManifests(deps)).toBe(0);
  expect((await stored(id)).manifests).toEqual(before.manifests);
  expect(await resignDueManifests(harness.deps)).toBeGreaterThan(0);
  expect((await stored(id)).manifestExpiresAt?.getTime()).toBeGreaterThan(before.manifestExpiresAt?.getTime() ?? 0);
});

test("an instance cannot download a file of another product or vendor", async () => {
  const { setup, instance } = await licensed();
  const other = await fixtures.licensed();
  const foreign = await release(other);
  const answer = await signed(setup, instance, "POST", `/v1/instance/artifacts/${foreign.fileId}/download`);
  expect(answer.status).toBe(404);
  expect(answer.json).toMatchObject({ code: "not_found" });
});

async function portalRelease(s: Awaited<ReturnType<typeof offlineShop>>, access: Record<string, unknown> = {}) {
  const artifact = await makeArtifact(s.ctx, {
    status: "published",
    publishedAt: PUBLISHED_AT,
    access: { states: ["valid", "grace"], plans: [], features: [], public: false, includeTrials: true, ...access },
  });
  const file = await makeArtifactFile(s.ctx, { artifact });
  return { artifact, file };
}

test("the portal lists the releases of a license and hands a signed URL with the same rule", async () => {
  const s = await offlineShop(harness, random);
  await harness.db
    .update(storeSettings)
    .set({ portalDownloadsEnabled: true })
    .where(eq(storeSettings.productId, s.productId));
  const who = await newBuyer(harness, s, random);
  const { license } = await keyedLicense(harness, s, who);
  const stranger = await newBuyer(harness, s, random);
  const allowed = await portalRelease(s);
  const refused = await portalRelease(s, { plans: ["plan_other"] });
  const call = portalCall(harness, s, who);
  const download = (fileId: string, licenseId = license.id, caller = call) =>
    caller("POST", `/v1/portal/artifact-files/${fileId}/download`, { licenseId });

  const listed = await call("GET", `/v1/portal/licenses/${license.id}/downloads`);
  expect(listed.status).toBe(200);
  expect(listed.json).toMatchObject({ data: [{ id: allowed.artifact.id, files: [{ id: allowed.file.id }] }] });

  const given = await download(allowed.file.id);
  expect(given.status).toBe(200);
  expect((given.json as { url: string }).url).toContain(`/v1/artifact-files/${allowed.file.id}/content?`);
  const [logged] = await harness.db
    .select()
    .from(artifactDownloads)
    .where(eq(artifactDownloads.artifactFileId, allowed.file.id));
  expect(logged).toMatchObject({ via: "portal", licenseId: license.id, storeCustomerId: who.id });
  const [event] = await harness.db.select().from(events).where(eq(events.licenseId, license.id));
  expect(event).toMatchObject({ action: "artifact.downloaded", actorType: "store_customer", actorId: who.id });

  const denied = await download(refused.file.id);
  expect(denied.status).toBe(403);
  expect(denied.json).toMatchObject({ code: "artifact_not_licensed", missing: "plan" });

  const foreign = await download(allowed.file.id, license.id, portalCall(harness, s, stranger));
  expect(foreign.status).toBe(404);

  await harness.db
    .update(storeSettings)
    .set({ portalDownloadsEnabled: false })
    .where(eq(storeSettings.productId, s.productId));
  const off = await call("GET", `/v1/portal/licenses/${license.id}/downloads`);
  expect(off.json).toMatchObject({ code: "portal_disabled" });
  expect((await download(allowed.file.id)).json).toMatchObject({ code: "portal_disabled" });
});

const ORIGIN = { host: "unknown.test", hostname: "unknown.test" };

async function resellerLicense(setup: Licensed, resellerId: string) {
  const plan = await makePlan(setup.ctx, { resellerId });
  const customer = await makeCustomer(setup.ctx, { resellerId, resellerProductId: setup.scope.productId });
  return (await makeLicense(setup.ctx, { plan, customer, resellerId })).id;
}

async function resellerClient(setup: Licensed, resellerId: string) {
  const plan = await makePlan(setup.ctx, { resellerId });
  const customer = await makeCustomer(setup.ctx, { resellerId, resellerProductId: setup.scope.productId });
  const license = await makeLicense(setup.ctx, { plan, customer, resellerId });
  const activation = await makeActivation(setup.ctx, { license });
  return {
    activationId: activation.id,
    vendorId: setup.scope.vendorId,
    productId: setup.scope.productId,
    mode: setup.scope.mode,
    licenseId: license.id,
    instanceJkt: activation.instanceJkt,
    epoch: activation.epoch ?? 0,
    signedAt: harness.clock.now(),
    fingerprint: "fingerprint",
  };
}

const fileIds = (files: { fileId: unknown }[]) => files.map((file) => String(file.fileId)).sort();

test("a client of a reseller never sees the variant of another reseller", async () => {
  const setup = await fixtures.licensed();
  const first = await makeReseller(setup.ctx, { topology: "tenant" });
  const second = await makeReseller(setup.ctx, { topology: "tenant" });
  const id = await draft(setup);
  const shared = await addFile(setup.owner, id, bytes("vendor amd64"));
  const arm = await addFile(setup.owner, id, bytes("vendor arm64"), {
    platform: "linux-arm64",
    filename: "app-linux-arm64.tar.gz",
  });
  const firstOwn = await addFile(setup.owner, id, bytes("first amd64"), { resellerId: first.id });
  const secondOwn = await addFile(setup.owner, id, bytes("second amd64"), { resellerId: second.id });
  const secondArm = await addFile(setup.owner, id, bytes("second arm64"), {
    platform: "linux-arm64",
    filename: "app-linux-arm64.tar.gz",
    resellerId: second.id,
  });
  expect((await harness.request(setup.owner, "POST", `/v1/artifacts/${id}/publish`)).status).toBe(200);
  const { manifests } = await stored(id);
  const firstClient = await resellerClient(setup, first.id);
  const secondClient = await resellerClient(setup, second.id);
  const vendorOnly = [bytes("second amd64"), bytes("second arm64")].map(sha);
  const firstOnly = [bytes("first amd64")].map(sha);

  const firstRelease = await latestInstanceArtifact(harness.deps, firstClient, { slug: "app" }, ORIGIN);
  expect(firstRelease.manifest).toBe(manifests[first.id] ?? "");
  expect(fileIds(firstRelease.files)).toEqual([firstOwn.id, arm.id].sort());
  const firstHashes = claimsOf(firstRelease.manifest).files.map((file) => file.sha256);
  for (const hash of vendorOnly) {
    expect(firstHashes).not.toContain(hash);
  }

  const secondRelease = await latestInstanceArtifact(harness.deps, secondClient, { slug: "app" }, ORIGIN);
  expect(secondRelease.manifest).toBe(manifests[second.id] ?? "");
  expect(fileIds(secondRelease.files)).toEqual([secondOwn.id, secondArm.id].sort());
  const secondHashes = claimsOf(secondRelease.manifest).files.map((file) => file.sha256);
  for (const hash of [...firstOnly, sha(bytes("vendor arm64"))]) {
    expect(secondHashes).not.toContain(hash);
  }
  expect(secondRelease.manifest).not.toBe(firstRelease.manifest);

  const listed = await listInstanceArtifacts(harness.deps, firstClient, {});
  expect(listed.data.flatMap((entry) => fileIds(entry.files))).toEqual([firstOwn.id, arm.id].sort());
  for (const foreign of [secondOwn.id, secondArm.id, shared.id === firstOwn.id ? "" : shared.id]) {
    if (foreign === "") {
      continue;
    }
    await expect(
      instanceDownload(harness.deps, firstClient, { fileId: foreign, ip: "203.0.113.10", origin: ORIGIN }),
    ).rejects.toMatchObject({ code: "not_found" });
  }
  const granted = await instanceDownload(harness.deps, firstClient, {
    fileId: firstOwn.id,
    ip: "203.0.113.10",
    origin: ORIGIN,
  });
  expect(granted.url).toContain(firstOwn.id);
});

test("a variant needs a reseller of the same vendor and a client of another vendor never lists it", async () => {
  const setup = await fixtures.licensed();
  const other = await fixtures.licensed();
  const mine = await makeReseller(setup.ctx, { topology: "tenant" });
  const theirs = await makeReseller(other.ctx, { topology: "tenant" });
  const id = await draft(setup);
  await addFile(setup.owner, id, bytes("vendor build"));
  const foreign = await harness.request(setup.owner, "POST", `/v1/artifacts/${id}/files`, {
    platform: "linux-amd64",
    filename: "app-linux-amd64.tar.gz",
    size: 4,
    sha256: sha(bytes("evil")),
    resellerId: theirs.id,
  });
  expect(foreign.status).toBe(404);
  const otherId = await draft(other);
  const theirFile = await addFile(other.owner, otherId, bytes("their reseller build"), { resellerId: theirs.id });
  const theirVendor = await addFile(other.owner, otherId, bytes("their vendor build"));
  expect((await harness.request(other.owner, "POST", `/v1/artifacts/${otherId}/publish`)).status).toBe(200);
  expect((await harness.request(setup.owner, "POST", `/v1/artifacts/${id}/publish`)).status).toBe(200);

  const client = await resellerClient(setup, mine.id);
  const listed = await listInstanceArtifacts(harness.deps, client, {});
  const ids = listed.data.flatMap((entry) => fileIds(entry.files));
  expect(ids).not.toContain(theirFile.id);
  expect(ids).not.toContain(theirVendor.id);
  for (const fileId of [theirFile.id, theirVendor.id]) {
    await expect(
      instanceDownload(harness.deps, client, { fileId, ip: "203.0.113.10", origin: ORIGIN }),
    ).rejects.toMatchObject({ code: "not_found" });
  }
});

test("without resellers.issuers a reseller client gets the vendor variant and no variant is deleted", async () => {
  const setup = await fixtures.licensed();
  const reseller = await makeReseller(setup.ctx, { topology: "tenant" });
  const id = await draft(setup, { access: { states: ["valid", "grace"], public: true } });
  const shared = await addFile(setup.owner, id, bytes("vendor amd64"));
  const own = await addFile(setup.owner, id, bytes("reseller arm64"), {
    platform: "linux-arm64",
    filename: "app-linux-arm64.tar.gz",
    resellerId: reseller.id,
  });
  const vendorArm = await addFile(setup.owner, id, bytes("vendor arm64"), {
    platform: "linux-arm64",
    filename: "app-linux-arm64.tar.gz",
  });
  expect((await harness.request(setup.owner, "POST", `/v1/artifacts/${id}/publish`)).status).toBe(200);
  const { manifests } = await stored(id);
  const client = await resellerClient(setup, reseller.id);
  const { deps } = await lockedApp();

  const demoted = await latestInstanceArtifact(deps, client, { slug: "app" }, ORIGIN);
  expect(demoted.manifest).toBe(manifests.vendor ?? "");
  expect(fileIds(demoted.files)).toEqual([shared.id, vendorArm.id].sort());
  expect((await listInstanceArtifacts(deps, client, {})).data.flatMap((entry) => fileIds(entry.files))).toEqual(
    [shared.id, vendorArm.id].sort(),
  );
  await expect(
    instanceDownload(deps, client, { fileId: own.id, ip: "203.0.113.10", origin: ORIGIN }),
  ).rejects.toMatchObject({ code: "not_found" });
  expect(
    (await instanceDownload(deps, client, { fileId: vendorArm.id, ip: "203.0.113.10", origin: ORIGIN })).url,
  ).toContain(vendorArm.id);

  const rows = await harness.db.select().from(artifactFiles).where(eq(artifactFiles.artifactId, id));
  expect(rows.filter((row) => row.resellerId === reseller.id)).toHaveLength(1);
  expect((await stored(id)).manifests[reseller.id]).toBe(manifests[reseller.id] ?? "");

  const restored = await latestInstanceArtifact(harness.deps, client, { slug: "app" }, ORIGIN);
  expect(restored.manifest).toBe(manifests[reseller.id] ?? "");
  expect(fileIds(restored.files)).toEqual([shared.id, own.id].sort());
});

test("a public channel never serves a reseller variant", async () => {
  const shop = await publicShop(harness, `ven_${"2".repeat(26)}`);
  const owner = shop.owner as TestPrincipal;
  const reseller = { id: fixtureId(random, "rsl_") };
  await harness.db.insert(resellers).values({
    id: reseller.id,
    vendorId: owner.vendorId,
    productId: shop.productId,
    mode: "test",
    slug: "public-reseller",
    name: "Public Reseller",
    topology: "tenant",
    status: "active",
    vendorAccess: "aggregate",
    ceiling: { features: [], limits: {} },
    contactEmail: "reseller@example.test",
  });
  const setup = { owner, scope: { productId: shop.productId } };
  const id = await draft(setup, { access: { states: ["valid"], public: true } });
  const vendor = await addFile(owner, id, bytes("public vendor build"));
  const own = await addFile(owner, id, bytes("public reseller build"), { resellerId: reseller.id });
  expect((await harness.request(owner, "POST", `/v1/artifacts/${id}/publish`)).status).toBe(200);
  const manifest = await shop.get(`/v1/public/products/${shop.slug}/artifacts/manifest?artifact=app&mode=test`);
  expect(manifest.status).toBe(200);
  expect((manifest.json as { files: { fileId: string }[] }).files.map((file) => file.fileId)).toEqual([vendor.id]);
  const download = (fileId: string) => `/v1/public/products/${shop.slug}/artifact-files/${fileId}/download?mode=test`;
  expect((await shop.post(download(vendor.id), {})).status).toBe(200);
  expect((await shop.post(download(own.id), {})).status).toBe(404);
});
