import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { artifactFiles } from "@marquekey/db/artifacts";
import { instanceSettings } from "@marquekey/db/settings";
import { fixtureId, seededRandom } from "@marquekey/db/testing/fixtures";
import { eq } from "drizzle-orm";
import { AUTHZ_MATRIX } from "../infra/authz.registry.ts";
import { createOutboundHttp } from "../infra/outbound-http.ts";
import { ROUTE_MODULES } from "../infra/routes.registry.ts";
import { type Request, type RouteClient, type TestPrincipal, useHarness } from "../infra/testing.ts";
import { presignRead, resolveStorage } from "./artifacts.storage.ts";

const endpoint = process.env.MARQUEKEY_TEST_MINIO_URL;
const accessKeyId = process.env.MARQUEKEY_TEST_MINIO_USER ?? "minioadmin";
const secretAccessKey = process.env.MARQUEKEY_TEST_MINIO_PASSWORD ?? "minioadmin123";
const bucket = process.env.MARQUEKEY_TEST_MINIO_BUCKET ?? "releases";

const harness = useHarness("artifacts_s3");
const outbound = createOutboundHttp({
  resolve: async () => ["127.0.0.1"],
  isAllowed: (_address, allowPrivate) => allowPrivate,
  connectTo: (address, port) => ({ host: address, port }),
  plainHttpAllowlist: new Set(endpoint ? [new URL(endpoint).host] : []),
  limits: async () => ({ timeoutMs: 10_000, maxBytes: 16 * 1024 * 1024, maxRedirects: 0 }),
});
let routes: RouteClient | null = null;
const request: Request = (...args) => {
  routes ??= harness.withRoutes(ROUTE_MODULES, AUTHZ_MATRIX, { ...harness.apiDeps, outbound });
  return routes.request(...args);
};
const vendorId = fixtureId(seededRandom("artifacts-s3"), "ven_");
const owner: TestPrincipal = { vendorId, mode: "test", resellerId: null };

interface FileBody {
  id: string;
  upload: { method: string; url: string; headers: Record<string, string> };
}

test.skipIf(!endpoint)("a release goes through S3 with presigned uploads and reads against MinIO", async () => {
  harness.clock.set(new Date());
  await harness.db.insert(instanceSettings).values({ key: "storageDestinations.allowPrivateAddresses", value: true });
  const configured = await request(owner, "PUT", "/v1/artifact-storage", {
    kind: "s3",
    config: { endpoint, bucket, folder: "vendor-a" },
    credentials: { accessKeyId, secretAccessKey },
  });
  expect(configured.status).toBe(200);
  const verified = await request(owner, "POST", "/v1/artifact-storage/verify");
  expect(verified.status).toBe(200);
  expect((verified.json as { verifiedAt: string | null }).verifiedAt).not.toBeNull();

  const product = (await request(owner, "POST", "/v1/products", { slug: "s3-product", name: "S3" })).json as {
    id: string;
  };
  const release = (
    await request(owner, "POST", "/v1/artifacts", {
      productId: product.id,
      name: "Server",
      slug: "server",
      version: "1.0.0",
    })
  ).json as { id: string };
  const data = new Uint8Array(300 * 1024).map((_, index) => (index * 7) % 256);
  const sha256 = createHash("sha256").update(data).digest("hex");
  const created = await request(owner, "POST", `/v1/artifacts/${release.id}/files`, {
    platform: "linux-amd64",
    filename: "server-1.tar.gz",
    contentType: "application/gzip",
    size: data.length,
    sha256,
  });
  expect(created.status).toBe(201);
  const file = created.json as FileBody;
  expect(file.upload.url.startsWith(`${endpoint}/${bucket}/vendor-a/test/${product.id}/${release.id}/`)).toBe(true);

  expect((await request(owner, "POST", `/v1/artifacts/${release.id}/publish`)).status).toBe(409);

  const other = data.map((byte) => byte ^ 0xff);
  expect(file.upload.headers).toEqual({ "x-amz-checksum-sha256": Buffer.from(sha256, "hex").toString("base64") });
  expect((await fetch(file.upload.url, { method: "PUT", body: data })).status).toBe(403);
  const swapped = await fetch(file.upload.url, { method: "PUT", headers: file.upload.headers, body: other });
  expect(swapped.status).toBeGreaterThanOrEqual(400);
  expect((await request(owner, "POST", `/v1/artifacts/${release.id}/publish`)).status).toBe(409);
  const uploaded = await fetch(file.upload.url, { method: "PUT", headers: file.upload.headers, body: data });
  expect(uploaded.status).toBe(200);
  const tampered = await fetch(file.upload.url.replace("X-Amz-Signature=", "X-Amz-Signature=00"), {
    method: "PUT",
    headers: file.upload.headers,
    body: data,
  });
  expect(tampered.status).toBe(403);

  const published = await request(owner, "POST", `/v1/artifacts/${release.id}/publish`);
  expect(published.status).toBe(200);
  expect(published.json).toMatchObject({ status: "published", files: [{ storage: "s3" }] });
  const replaced = await fetch(file.upload.url, { method: "PUT", headers: file.upload.headers, body: other });
  expect(replaced.status).toBeGreaterThanOrEqual(400);

  const [row] = await harness.db.select().from(artifactFiles).where(eq(artifactFiles.id, file.id));
  expect(row?.uploadedAt).not.toBeNull();
  const storage = await resolveStorage(harness.deps, harness.db, vendorId);
  const read = presignRead(
    harness.deps,
    storage,
    { id: file.id, vendorId, storageKey: row?.storageKey ?? "", filename: row?.filename ?? "" },
    { ttlSeconds: 300, downloadId: "adl_test" },
  );
  const downloaded = await fetch(read.url);
  expect(downloaded.status).toBe(200);
  expect(downloaded.headers.get("content-disposition")).toContain("attachment");
  expect(downloaded.headers.get("content-disposition")).toContain("server-1.tar.gz");
  expect(
    createHash("sha256")
      .update(new Uint8Array(await downloaded.arrayBuffer()))
      .digest("hex"),
  ).toBe(sha256);
  expect((await fetch(read.url.replace(file.id, "other"))).status).toBe(403);
  const otherKey = presignRead(
    harness.deps,
    storage,
    { id: file.id, vendorId, storageKey: `${row?.storageKey}-missing`, filename: "x" },
    { ttlSeconds: 300, downloadId: "adl_test" },
  );
  expect((await fetch(otherKey.url)).status).toBe(404);

  harness.clock.set(new Date(Date.now() - 10 * 60 * 1000));
  const expired = presignRead(
    harness.deps,
    storage,
    { id: file.id, vendorId, storageKey: row?.storageKey ?? "", filename: "x" },
    { ttlSeconds: 30, downloadId: "adl_test" },
  );
  expect(expired.url).toContain("X-Amz-Expires=30");
  expect((await fetch(expired.url)).status).toBe(403);
});

test.skipIf(!endpoint)(
  "changing the bucket without the existing files is refused when the storage is verified",
  async () => {
    harness.clock.set(new Date());
    const moved = await request(owner, "PUT", "/v1/artifact-storage", {
      kind: "s3",
      config: { endpoint, bucket, folder: "vendor-b" },
    });
    expect(moved.status).toBe(200);
    const refused = await request(owner, "POST", "/v1/artifact-storage/verify");
    expect(refused.status).toBe(409);
    expect(refused.json).toMatchObject({ code: "artifact_storage_in_use" });
    const [unverified] = (await request(owner, "GET", "/v1/artifact-storage").then((r) => [r.json])) as [
      { verifiedAt: string | null },
    ];
    expect(unverified.verifiedAt).toBeNull();
    const back = await request(owner, "PUT", "/v1/artifact-storage", {
      kind: "s3",
      config: { endpoint, bucket, folder: "vendor-a" },
    });
    expect(back.status).toBe(200);
    expect((await request(owner, "POST", "/v1/artifact-storage/verify")).status).toBe(200);
    expect((await request(owner, "PUT", "/v1/artifact-storage", { kind: "local" })).status).toBe(409);
  },
);
