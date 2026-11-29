import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { artifactDownloads, artifactFiles, artifactStorage, artifacts } from "@marquekey/db/artifacts";
import { events } from "@marquekey/db/events";
import { testDataPurges } from "@marquekey/db/test-data";
import {
  makeArtifact,
  makeArtifactDownload,
  makeArtifactFile,
  makeArtifactStorage,
} from "@marquekey/db/testing/artifacts.factory";
import { createFixtureContext, fixtureId, seededRandom } from "@marquekey/db/testing/fixtures";
import { makeProduct } from "@marquekey/db/testing/products.factory";
import { makeVendor } from "@marquekey/db/testing/vendors.factory";
import { addDays } from "@marquekey/platform/time";
import { and, eq } from "drizzle-orm";
import { CLIENT_IP_HEADER } from "../infra/client-ip.ts";
import { type TestPrincipal, useHarness } from "../infra/testing.ts";
import { runTestDataPurges } from "../test-data/test-data.service.ts";
import { purgeArtifactDownloads } from "./artifacts.retention.ts";
import { localPath, readLocal, signLocalUrl, statLocal, verifyLocalUrl } from "./artifacts.storage.ts";

const random = seededRandom("artifacts");
const harness = useHarness("artifacts");
const vendorId = fixtureId(random, "ven_");

const owner = (extra: Partial<TestPrincipal> = {}): TestPrincipal => ({
  vendorId,
  mode: "test",
  resellerId: null,
  ...extra,
});

interface FileBody {
  id: string;
  size: number;
  uploadedAt: string | null;
  storage: string;
  upload: { method: string; url: string; needsCredential: boolean };
}

interface ArtifactBody {
  id: string;
  status: string;
  files: FileBody[];
  version: string;
  access: { states: string[]; includeTrials: boolean };
}

let counter = 0;
async function newProduct() {
  const created = await harness.request(owner(), "POST", "/v1/products", {
    slug: `artifacts-${counter++}`,
    name: "Artifacts product",
  });
  return (created.json as { id: string }).id;
}

async function newRelease(productId: string, extra: Record<string, unknown> = {}) {
  const created = await harness.request(owner(), "POST", "/v1/artifacts", {
    productId,
    name: "Server",
    slug: "server",
    version: `1.${counter++}.0`,
    ...extra,
  });
  expect(created.status).toBe(201);
  return created.json as ArtifactBody;
}

const bytes = (text: string) => new TextEncoder().encode(text);
const sha = (data: Uint8Array) => createHash("sha256").update(data).digest("hex");

async function addFile(artifactId: string, data: Uint8Array, extra: Record<string, unknown> = {}) {
  return harness.request(owner(), "POST", `/v1/artifacts/${artifactId}/files`, {
    platform: "linux-amd64",
    filename: "server-linux-amd64.tar.gz",
    contentType: "application/gzip",
    size: data.length,
    sha256: sha(data),
    ...extra,
  });
}

async function uploadLocal(artifactId: string, file: FileBody, data: Uint8Array) {
  const path = new URL(file.upload.url).pathname;
  expect(path).toBe(`/v1/artifacts/${artifactId}/files/${file.id}/content`);
  const response = await harness.app.request(`https://marquekey.test${path}`, {
    method: "PUT",
    headers: {
      ...(await harness.credentialHeaders(owner())),
      [CLIENT_IP_HEADER]: "203.0.113.10",
      "content-type": "application/octet-stream",
    },
    body: data as BodyInit,
  });
  return { status: response.status, json: (await response.json().catch(() => null)) as unknown };
}

test("a release goes from draft to published and the listing carries its files", async () => {
  const productId = await newProduct();
  const release = await newRelease(productId);
  expect(release).toMatchObject({ status: "draft", files: [] });
  expect(release.access).toMatchObject({ states: ["valid", "grace"], includeTrials: false });
  const data = bytes("the first release");
  const created = await addFile(release.id, data);
  expect(created.status).toBe(201);
  const file = created.json as FileBody;
  expect(file).toMatchObject({ storage: "local", uploadedAt: null, upload: { method: "PUT", needsCredential: true } });
  expect((await harness.request(owner(), "POST", `/v1/artifacts/${release.id}/publish`)).status).toBe(409);
  expect((await uploadLocal(release.id, file, data)).status).toBe(200);
  const published = await harness.request(owner(), "POST", `/v1/artifacts/${release.id}/publish`);
  expect(published.status).toBe(200);
  expect(published.json).toMatchObject({ status: "published", files: [{ id: file.id }] });
  const listed = await harness.request(owner(), "GET", `/v1/artifacts?productId=${productId}&status=published`);
  expect((listed.json as { data: ArtifactBody[] }).data.map((row) => row.id)).toEqual([release.id]);
  const actions = await harness.db
    .select({ action: events.action })
    .from(events)
    .where(and(eq(events.vendorId, vendorId), eq(events.mode, "test")));
  expect(actions.map((row) => row.action)).toEqual(
    expect.arrayContaining(["artifact.created", "artifact.file_added", "artifact.published"]),
  );
});

test("an upload that does not match its declared size or checksum is refused and not kept", async () => {
  const release = await newRelease(await newProduct());
  const declared = bytes("declared content");
  const file = (await addFile(release.id, declared)).json as FileBody;
  const wrong = await uploadLocal(release.id, file, bytes("another content!"));
  expect(wrong.status).toBe(422);
  expect(wrong.json).toMatchObject({ code: "artifact_upload_mismatch" });
  const tooLong = await uploadLocal(release.id, file, bytes("declared content, and more"));
  expect(tooLong.status).toBe(413);
  const [row] = await harness.db.select().from(artifactFiles).where(eq(artifactFiles.id, file.id));
  expect(row?.uploadedAt).toBeNull();
  expect((await uploadLocal(release.id, file, declared)).status).toBe(200);
  expect((await uploadLocal(release.id, file, declared)).status).toBe(409);
});

test("a file bigger than an ordinary request body uploads, streamed to disk, and downloads back intact", async () => {
  const release = await newRelease(await newProduct());
  const data = new Uint8Array(900 * 1024).map((_, index) => index % 251);
  const file = (await addFile(release.id, data)).json as FileBody;
  expect((await uploadLocal(release.id, file, data)).status).toBe(200);
  const [row] = await harness.db.select().from(artifactFiles).where(eq(artifactFiles.id, file.id));
  const stored = await readLocal(harness.deps, vendorId, row?.storageKey ?? "");
  expect(sha(stored)).toBe(sha(data));
});

test("a file larger than the instance allows is refused before anything is stored", async () => {
  const release = await newRelease(await newProduct());
  const refused = await harness.request(owner(), "POST", `/v1/artifacts/${release.id}/files`, {
    platform: "any",
    filename: "huge.bin",
    size: 3 * 1024 ** 3,
    sha256: "0".repeat(64),
  });
  expect(refused.status).toBe(413);
  expect(refused.json).toMatchObject({ code: "artifact_too_large" });
});

test("a content type that is not a media type is refused before it can reach a response header", async () => {
  const release = await newRelease(await newProduct());
  const data = bytes("content");
  for (const contentType of ["text/html\r\nset-cookie: a=1", "gzip", 'application/gzip; x="\n"']) {
    expect((await addFile(release.id, data, { contentType })).status).toBe(400);
  }
  expect((await addFile(release.id, data, { contentType: "application/vnd.debian.binary-package" })).status).toBe(201);
});

test("a release and a platform variant are unique, and a withdrawn release cannot change", async () => {
  const productId = await newProduct();
  const release = await newRelease(productId, { version: "9.0.0" });
  const again = await harness.request(owner(), "POST", "/v1/artifacts", {
    productId,
    name: "Server",
    slug: "server",
    version: "9.0.0",
  });
  expect(again.status).toBe(409);
  expect(again.json).toMatchObject({ code: "artifact_exists" });
  const data = bytes("variant");
  expect((await addFile(release.id, data)).status).toBe(201);
  const duplicate = await addFile(release.id, data);
  expect(duplicate.status).toBe(409);
  expect(duplicate.json).toMatchObject({ code: "artifact_file_exists" });
  expect((await harness.request(owner(), "POST", `/v1/artifacts/${release.id}/yank`, {})).status).toBe(409);
  const file = (await harness.db.select().from(artifactFiles).where(eq(artifactFiles.artifactId, release.id)))[0];
  expect(file).toBeDefined();
  await harness.db
    .update(artifactFiles)
    .set({ uploadedAt: new Date() })
    .where(eq(artifactFiles.artifactId, release.id));
  await harness.request(owner(), "POST", `/v1/artifacts/${release.id}/publish`);
  const yanked = await harness.request(owner(), "POST", `/v1/artifacts/${release.id}/yank`, { reason: "bad build" });
  expect(yanked.json).toMatchObject({ status: "yanked", yankReason: "bad build" });
  expect((await harness.request(owner(), "PATCH", `/v1/artifacts/${release.id}`, { name: "Renamed" })).status).toBe(
    409,
  );
  expect((await addFile(release.id, data, { platform: "any" })).status).toBe(409);
});

test("the access rule is data with defaults and can be changed while the release is not withdrawn", async () => {
  const release = await newRelease(await newProduct(), {
    access: { states: ["valid", "grace", "expired"], publishedBefore: "contract_end", features: ["sso"] },
  });
  expect(release.access).toMatchObject({ states: ["valid", "grace", "expired"], publishedBefore: "contract_end" });
  const patched = await harness.request(owner(), "PATCH", `/v1/artifacts/${release.id}`, {
    access: { public: true },
  });
  expect(patched.json).toMatchObject({ access: { public: true, states: ["valid", "grace"] } });
  const invalid = await harness.request(owner(), "POST", "/v1/artifacts", {
    productId: (await harness.db.select().from(artifacts).where(eq(artifacts.id, release.id)))[0]?.productId,
    name: "x",
    slug: "Bad Slug",
    version: "1.0.0",
  });
  expect(invalid.status).toBe(400);
});

test("API keys need the artifacts scopes and a reseller credential never reaches the releases", async () => {
  const productId = await newProduct();
  const readOnly = owner({ credential: "api_key", scopes: ["artifacts:read"] });
  expect((await harness.request(readOnly, "GET", "/v1/artifacts")).status).toBe(200);
  const refused = await harness.request(readOnly, "POST", "/v1/artifacts", {
    productId,
    name: "x",
    slug: "x",
    version: "1.0.0",
  });
  expect(refused.status).toBe(403);
  const writer = owner({ credential: "api_key", scopes: ["artifacts:write"] });
  expect((await harness.request(writer, "GET", "/v1/artifacts")).status).toBe(403);
  const noStorage = owner({ credential: "api_key", scopes: ["artifacts:write", "artifacts:read"] });
  expect((await harness.request(noStorage, "GET", "/v1/artifact-storage")).status).toBe(401);
  const reseller: TestPrincipal = { vendorId, mode: "test", resellerId: fixtureId(random, "res_") };
  const asReseller = await harness.request(reseller, "GET", "/v1/artifacts");
  expect([403, 404]).toContain(asReseller.status);
});

test("the storage of a vendor is local by default and its S3 credentials are sealed and never come back", async () => {
  const initial = await harness.request(owner(), "GET", "/v1/artifact-storage");
  expect(initial.json).toMatchObject({ kind: "local", isDefault: true, hasCredentials: false });
  expect((initial.json as { maxFileBytes: number }).maxFileBytes).toBeGreaterThan(0);
  const configured = await harness.request(owner(), "PUT", "/v1/artifact-storage", {
    kind: "s3",
    config: { endpoint: "http://s3.lan.test", bucket: "releases" },
    credentials: { accessKeyId: "AKIAEXAMPLE", secretAccessKey: "the-secret-access-key" },
  });
  expect(configured.status).toBe(200);
  expect(configured.json).toMatchObject({ kind: "s3", hasCredentials: true, verifiedAt: null, isDefault: false });
  expect(configured.text).not.toContain("the-secret-access-key");
  expect(configured.text).not.toContain("AKIAEXAMPLE");
  const [row] = await harness.db.select().from(artifactStorage).where(eq(artifactStorage.vendorId, vendorId));
  expect(row?.credentialsEnc?.startsWith("v2.")).toBe(true);
  expect(row?.credentialsEnc).not.toContain("the-secret-access-key");
  const release = await newRelease(await newProduct());
  const unverified = await addFile(release.id, bytes("abc"));
  expect(unverified.status).toBe(409);
  expect(unverified.json).toMatchObject({ code: "artifact_storage_unverified" });
  const keep = await harness.request(owner(), "PUT", "/v1/artifact-storage", {
    kind: "s3",
    config: { endpoint: "http://s3.lan.test", bucket: "other-bucket" },
  });
  expect(keep.json).toMatchObject({ config: { bucket: "other-bucket" }, hasCredentials: true });
  const back = await harness.request(owner(), "PUT", "/v1/artifact-storage", { kind: "local" });
  expect(back.json).toMatchObject({ kind: "local", hasCredentials: false });
  expect((await harness.request(owner(), "PUT", "/v1/artifact-storage", { kind: "local", config: {} })).status).toBe(
    400,
  );
  expect((await harness.request(owner(), "PUT", "/v1/artifact-storage", { kind: "s3" })).status).toBe(400);
});

test("going back to local storage is refused while files live in S3", async () => {
  const other = fixtureId(random, "ven_");
  const ctx = createFixtureContext(harness.sql, {
    seed: "artifacts:s3-files",
    tenant: { vendorId: other, productId: fixtureId(random, "prod_"), mode: "test", resellerId: null },
  });
  await makeVendor(ctx);
  await makeProduct(ctx);
  const artifact = await makeArtifact(ctx);
  await makeArtifactFile(ctx, { artifact, storage: "s3" });
  const principal: TestPrincipal = { vendorId: other, mode: "test", resellerId: null };
  const refused = await harness.request(principal, "PUT", "/v1/artifact-storage", { kind: "local" });
  expect(refused.status).toBe(409);
  expect(refused.json).toMatchObject({ code: "artifact_storage_in_use" });
});

test("the local storage verifies by writing, reading and deleting a probe file", async () => {
  const verified = await harness.request(owner(), "POST", "/v1/artifact-storage/verify");
  expect(verified.status).toBe(200);
  expect(verified.json).toMatchObject({ kind: "local" });
  expect((verified.json as { verifiedAt: string | null }).verifiedAt).not.toBeNull();
});

test("a signed local URL covers the file, the vendor, the expiry and the download", () => {
  const kek = Buffer.alloc(32, 7).toString("base64");
  const expiresAt = new Date("2026-06-01T00:05:00Z");
  const claims = { fileId: "arf_1", vendorId: "ven_1", downloadId: "adl_1", expiresAt };
  const url = new URL(signLocalUrl(kek, "https://api.example.test", claims));
  const query = Object.fromEntries(url.searchParams);
  const given = { fileId: "arf_1", vendorId: "ven_1", downloadId: "adl_1", exp: query.exp ?? "", sig: query.sig ?? "" };
  const now = new Date("2026-06-01T00:00:00Z");
  expect(url.pathname).toBe("/v1/artifact-files/arf_1/content");
  expect(verifyLocalUrl(kek, given, now)).toBe(true);
  expect(verifyLocalUrl(kek, given, new Date("2026-06-01T00:05:00Z"))).toBe(false);
  expect(verifyLocalUrl(kek, { ...given, fileId: "arf_2" }, now)).toBe(false);
  expect(verifyLocalUrl(kek, { ...given, vendorId: "ven_2" }, now)).toBe(false);
  expect(verifyLocalUrl(kek, { ...given, downloadId: "adl_2" }, now)).toBe(false);
  expect(verifyLocalUrl(kek, { ...given, exp: String(Number(given.exp) + 600) }, now)).toBe(false);
  expect(verifyLocalUrl(Buffer.alloc(32, 8).toString("base64"), given, now)).toBe(false);
});

test("clearing test data removes the test releases, files and downloads of a product and keeps live", async () => {
  const product = await harness.request(owner(), "POST", "/v1/products", { slug: "artifacts-purge", name: "Purge" });
  const productId = (product.json as { id: string }).id;
  const ctx = createFixtureContext(harness.sql, {
    seed: "artifacts:purge",
    tenant: { vendorId, productId, mode: "test", resellerId: null },
  });
  const artifact = await makeArtifact(ctx);
  const file = await makeArtifactFile(ctx, { artifact });
  await makeArtifactDownload(ctx, { file });
  const live = await harness.request(owner({ mode: "live" }), "POST", "/v1/artifacts", {
    productId,
    name: "Server",
    slug: "server",
    version: "1.0.0",
  });
  expect(live.status).toBe(201);
  const requested = await harness.request(
    owner(),
    "DELETE",
    `/v1/test-data?product=${productId}&confirm=artifacts-purge`,
  );
  expect(requested.status).toBe(202);
  for (let round = 0; round < 50; round += 1) {
    await runTestDataPurges(harness.deps);
    const [row] = await harness.db
      .select()
      .from(testDataPurges)
      .where(eq(testDataPurges.id, (requested.json as { id: string }).id));
    if (row?.status === "done") {
      break;
    }
  }
  const left = await harness.db.select().from(artifacts).where(eq(artifacts.productId, productId));
  expect(left.map((row) => row.mode)).toEqual(["live"]);
  expect(await harness.db.select().from(artifactFiles).where(eq(artifactFiles.productId, productId))).toHaveLength(0);
  expect(
    await harness.db.select().from(artifactDownloads).where(eq(artifactDownloads.productId, productId)),
  ).toHaveLength(0);
});

async function runPurge(id: string) {
  for (let round = 0; round < 50; round += 1) {
    await runTestDataPurges(harness.deps);
    const [row] = await harness.db.select().from(testDataPurges).where(eq(testDataPurges.id, id));
    if (row?.status === "done") {
      return;
    }
  }
  throw new Error("the purge did not finish");
}

test("clearing test data removes the stored objects under test and keeps the ones of live", async () => {
  const product = await harness.request(owner(), "POST", "/v1/products", {
    slug: "artifacts-objects",
    name: "Objects",
  });
  const productId = (product.json as { id: string }).id;
  const fileOf = async (mode: "test" | "live") => {
    const ctx = createFixtureContext(harness.sql, {
      seed: `artifacts:objects:${mode}`,
      tenant: { vendorId, productId, mode, resellerId: null },
    });
    const file = await makeArtifactFile(ctx, { artifact: await makeArtifact(ctx) });
    const path = localPath(harness.deps, vendorId, file.storageKey);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, mode);
    return file;
  };
  const testFile = await fileOf("test");
  const liveFile = await fileOf("live");
  expect(testFile.storageKey).toStartWith(`test/${productId}/`);
  const requested = await harness.request(
    owner(),
    "DELETE",
    `/v1/test-data?product=${productId}&confirm=artifacts-objects`,
  );
  expect(requested.status).toBe(202);
  await runPurge((requested.json as { id: string }).id);
  expect(await statLocal(harness.deps, vendorId, testFile.storageKey)).toBeNull();
  expect(await statLocal(harness.deps, vendorId, liveFile.storageKey)).not.toBeNull();
});

test("a stored object that cannot be reached does not stop clearing test data", async () => {
  const product = await harness.request(owner(), "POST", "/v1/products", { slug: "artifacts-stuck", name: "Stuck" });
  const productId = (product.json as { id: string }).id;
  const ctx = createFixtureContext(harness.sql, {
    seed: "artifacts:stuck",
    tenant: { vendorId, productId, mode: "test", resellerId: null },
  });
  await makeArtifactStorage(ctx, { verifiedAt: null });
  await makeArtifactFile(ctx, { artifact: await makeArtifact(ctx), storage: "s3" });
  const requested = await harness.request(
    owner(),
    "DELETE",
    `/v1/test-data?product=${productId}&confirm=artifacts-stuck`,
  );
  expect(requested.status).toBe(202);
  await runPurge((requested.json as { id: string }).id);
  expect(await harness.db.select().from(artifactFiles).where(eq(artifactFiles.productId, productId))).toHaveLength(0);
  await harness.db.delete(artifactStorage).where(eq(artifactStorage.vendorId, vendorId));
});

test("the download log is kept for the days of the vendor setting and then purged", async () => {
  const ctx = createFixtureContext(harness.sql, {
    seed: "artifacts:retention",
    tenant: { vendorId, productId: await newProduct(), mode: "test", resellerId: null },
  });
  const artifact = await makeArtifact(ctx);
  const file = await makeArtifactFile(ctx, { artifact });
  const now = harness.clock.now();
  const fresh = await makeArtifactDownload(ctx, { file, createdAt: addDays(now, -10) });
  const old = await makeArtifactDownload(ctx, { file, createdAt: addDays(now, -400) });
  expect(await purgeArtifactDownloads(harness.deps)).toBeGreaterThanOrEqual(1);
  const left = (await harness.db.select({ id: artifactDownloads.id }).from(artifactDownloads)).map((row) => row.id);
  expect(left).toContain(fresh.id);
  expect(left).not.toContain(old.id);
});
