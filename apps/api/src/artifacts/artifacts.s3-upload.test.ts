import { afterAll, beforeAll, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readdir } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { artifactFiles, artifactStorage } from "@marquekey/db/artifacts";
import { instanceSettings } from "@marquekey/db/settings";
import { fixtureId, seededRandom } from "@marquekey/db/testing/fixtures";
import { eq } from "drizzle-orm";
import { AUTHZ_MATRIX } from "../infra/authz.registry.ts";
import { createOutboundHttp, isPrivateAddress } from "../infra/outbound-http.ts";
import { ROUTE_MODULES } from "../infra/routes.registry.ts";
import { type Request, type RouteClient, type TestPrincipal, useHarness } from "../infra/testing.ts";
import { vendorArtifactDirectory } from "./artifacts.storage.ts";

const BUCKET = "releases";
const objects = new Map<string, Uint8Array>();
const bucket = createServer(async (incoming, response) => {
  const path = decodeURIComponent(new URL(incoming.url ?? "/", "http://bucket.test").pathname);
  if (incoming.method === "PUT") {
    const chunks: Buffer[] = [];
    for await (const chunk of incoming) {
      chunks.push(chunk as Buffer);
    }
    objects.set(path, new Uint8Array(Buffer.concat(chunks)));
    response.writeHead(200, { etag: '"etag"' }).end();
    return;
  }
  if (incoming.method === "DELETE") {
    objects.delete(path);
    response.writeHead(204).end();
    return;
  }
  const stored = objects.get(path);
  response.writeHead(stored ? 200 : 404).end(stored ?? "");
});
const endpoint = "http://s3.lan.test";
let port = 0;

beforeAll(async () => {
  await new Promise<void>((resolve) => bucket.listen(0, "127.0.0.1", resolve));
  port = (bucket.address() as AddressInfo).port;
});

afterAll(() => {
  bucket.close();
});

const harness = useHarness("artifacts_s3_upload");
const outbound = createOutboundHttp({
  resolve: async () => ["10.0.0.5"],
  isAllowed: (address, allowPrivate) => allowPrivate && isPrivateAddress(address),
  connectTo: () => ({ host: "127.0.0.1", port }),
  plainHttpAllowlist: new Set(),
  limits: async () => ({ timeoutMs: 10_000, maxBytes: 16 * 1024 * 1024, maxRedirects: 0 }),
});
let routes: RouteClient | null = null;
const request: Request = (...args) => {
  routes ??= harness.withRoutes(ROUTE_MODULES, AUTHZ_MATRIX, { ...harness.apiDeps, outbound });
  return routes.request(...args);
};
const random = seededRandom("artifacts-s3-upload");
const sha = (data: Uint8Array) => createHash("sha256").update(data).digest("hex");

let counter = 0;

async function s3Vendor() {
  const vendorId = fixtureId(random, "ven_");
  const owner: TestPrincipal = { vendorId, mode: "test", resellerId: null, credential: "cookie" };
  await harness.db
    .insert(instanceSettings)
    .values({ key: "storageDestinations.allowPrivateAddresses", value: true })
    .onConflictDoNothing();
  const configured = await request(owner, "PUT", "/v1/artifact-storage", {
    kind: "s3",
    config: { endpoint, bucket: BUCKET, folder: "vendor" },
    credentials: { accessKeyId: "AKIAUPLOAD", secretAccessKey: "upload-secret" },
  });
  expect(configured.status).toBe(200);
  await harness.db
    .update(artifactStorage)
    .set({ verifiedAt: harness.clock.now() })
    .where(eq(artifactStorage.vendorId, vendorId));
  const product = await request(owner, "POST", "/v1/products", { slug: `s3-upload-${counter++}`, name: "S3" });
  const productId = (product.json as { id: string }).id;
  const release = await request(owner, "POST", "/v1/artifacts", {
    productId,
    name: "Server",
    slug: "server",
    version: "1.0.0",
  });
  return { vendorId, owner, productId, releaseId: (release.json as { id: string }).id };
}

async function addFile(owner: TestPrincipal, releaseId: string, data: Uint8Array) {
  const created = await request(owner, "POST", `/v1/artifacts/${releaseId}/files`, {
    platform: "linux-amd64",
    filename: "server-linux-amd64.tar.gz",
    contentType: "application/gzip",
    size: data.length,
    sha256: sha(data),
  });
  expect(created.status).toBe(201);
  return created.json as { id: string; storage: string; upload: { url: string; needsCredential: boolean } };
}

function upload(owner: TestPrincipal, releaseId: string, fileId: string, data: Uint8Array) {
  return request(owner, "PUT", `/v1/artifacts/${releaseId}/files/${fileId}/content`, undefined, { raw: data });
}

async function spoolEntries(vendorId: string) {
  return readdir(join(vendorArtifactDirectory(harness.deps, vendorId), ".spool")).catch(() => []);
}

test("the dashboard uploads a file of an S3 storage through the API and the bucket keeps it with its checksum", async () => {
  const { vendorId, owner, productId, releaseId } = await s3Vendor();
  const data = new Uint8Array(200 * 1024).map((_, index) => (index * 13) % 251);
  const file = await addFile(owner, releaseId, data);
  expect(file.storage).toBe("s3");
  expect(file.upload.needsCredential).toBe(false);

  const uploaded = await upload(owner, releaseId, file.id, data);
  expect(uploaded.status).toBe(200);
  expect((uploaded.json as { uploadedAt: string | null }).uploadedAt).not.toBeNull();
  const key = `/${BUCKET}/vendor/test/${productId}/${releaseId}/${file.id}`;
  const stored = objects.get(key);
  expect(stored && sha(stored)).toBe(sha(data));
  expect(await spoolEntries(vendorId)).toEqual([]);

  expect((await upload(owner, releaseId, file.id, data)).status).toBe(409);
  const published = await request(owner, "POST", `/v1/artifacts/${releaseId}/publish`);
  expect(published.status).toBe(200);
});

test("an S3 upload through the API that breaks its declared size or checksum never reaches the bucket", async () => {
  const { vendorId, owner, productId, releaseId } = await s3Vendor();
  const data = new TextEncoder().encode("declared release content");
  const file = await addFile(owner, releaseId, data);
  const key = `/${BUCKET}/vendor/test/${productId}/${releaseId}/${file.id}`;

  const swapped = await upload(owner, releaseId, file.id, new TextEncoder().encode("another release content!"));
  expect([swapped.status, (swapped.json as { code: string }).code]).toEqual([422, "artifact_upload_mismatch"]);
  const longer = await upload(
    owner,
    releaseId,
    file.id,
    new TextEncoder().encode("declared release content, and more"),
  );
  expect([longer.status, (longer.json as { code: string }).code]).toEqual([413, "artifact_too_large"]);
  const shorter = await upload(owner, releaseId, file.id, new TextEncoder().encode("declared"));
  expect(shorter.status).toBe(422);
  expect(objects.has(key)).toBe(false);
  expect(await spoolEntries(vendorId)).toEqual([]);
  const [row] = await harness.db.select().from(artifactFiles).where(eq(artifactFiles.id, file.id));
  expect(row?.uploadedAt).toBeNull();

  await harness.db.insert(instanceSettings).values({ key: "artifacts.maxFileBytes", value: 1024 * 1024 });
  try {
    const oversized = await upload(owner, releaseId, file.id, new Uint8Array(1024 * 1024 + 1));
    expect(oversized.status).toBe(413);
  } finally {
    await harness.db.delete(instanceSettings).where(eq(instanceSettings.key, "artifacts.maxFileBytes"));
  }
  expect(objects.has(key)).toBe(false);
});

test("another vendor or the other mode cannot upload into a release and gets the same not found", async () => {
  const { owner, productId, releaseId } = await s3Vendor();
  const data = new TextEncoder().encode("release of vendor a");
  const file = await addFile(owner, releaseId, data);
  const key = `/${BUCKET}/vendor/test/${productId}/${releaseId}/${file.id}`;
  const other = await s3Vendor();
  const foreign = await upload(other.owner, releaseId, file.id, data);
  const unknown = await upload(other.owner, other.releaseId, "arf_unknown", data);
  expect([foreign.status, (foreign.json as { code: string }).code]).toEqual([404, "not_found"]);
  expect((foreign.json as { detail: string }).detail).toBe((unknown.json as { detail: string }).detail);
  const live = await upload({ ...owner, mode: "live" }, releaseId, file.id, data);
  expect(live.status).toBe(404);
  expect(objects.has(key)).toBe(false);
  expect((await upload(owner, releaseId, file.id, data)).status).toBe(200);
});
