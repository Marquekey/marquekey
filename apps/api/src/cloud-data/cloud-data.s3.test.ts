import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dataExports, dataImports } from "@marquekey/db/cloud-data";
import { ensureTenantMember } from "@marquekey/db/testing/users.factory";
import { addDays } from "@marquekey/platform/time";
import { eq } from "drizzle-orm";
import { useHarness } from "../infra/testing.ts";
import { runExportTick } from "./cloud-data.export.ts";
import { dataFiles } from "./cloud-data.files.ts";
import { importKey, snapshotKey } from "./cloud-data.service.ts";
import { useDataBucket } from "./testing/cloud-data.bucket.ts";
import { keyPair, seededVendor, uploadExport } from "./testing/cloud-data.fixtures.ts";

const harness = useHarness("cloud_data_s3");
const PASSPHRASE = "correct horse battery staple";
const bucket = useDataBucket(harness);
let apiDirectory = "";
let workerDirectory = "";
const original = {} as { exports: typeof harness.deps.exports };
const stored = bucket.stored;
const objects = bucket.objects;

beforeAll(async () => {
  apiDirectory = await mkdtemp(join(tmpdir(), "marquekey-data-api-"));
  workerDirectory = await mkdtemp(join(tmpdir(), "marquekey-data-worker-"));
  original.exports = harness.deps.exports;
  Object.assign(harness.deps, { exports: { directory: apiDirectory } });
});

afterAll(async () => {
  Object.assign(harness.deps, original);
  await rm(apiDirectory, { recursive: true, force: true });
  await rm(workerDirectory, { recursive: true, force: true });
});

test("the worker builds the export in the bucket and the api serves it without a shared volume", async () => {
  const owner = await seededVendor(harness);
  const keys = await keyPair();
  const created = await harness.request(owner, "POST", "/v1/cloud/exports", {
    scope: "both",
    recipient: keys.recipient,
  });
  expect(created.status).toBe(201);
  const id = (created.json as { id: string }).id;
  const worker = { ...harness.apiDeps, exports: { directory: workerDirectory } };
  await runExportTick(worker);
  const [row] = await harness.db.select().from(dataExports).where(eq(dataExports.id, id));
  expect(row?.status).toBe("ready");
  expect(stored()).toContain(`/cloud/data/${row?.objectKey}`);
  expect(
    await readdir(workerDirectory, { recursive: true }).then((names) => names.filter((n) => n.endsWith(".age"))),
  ).toEqual([]);
  expect(await readdir(apiDirectory)).toEqual([]);

  const download = await harness.app.request(`http://localhost/v1/cloud/exports/${id}/download`, {
    headers: await harness.credentialHeaders(owner),
  });
  expect(download.status).toBe(200);
  const bytes = Buffer.from(await download.arrayBuffer());
  expect(bytes.equals(objects.get(`/cloud/data/${row?.objectKey}`) as Buffer)).toBe(true);
  expect(download.headers.get("content-length")).toBe(String(bytes.length));

  const deleted = await harness.request(owner, "DELETE", `/v1/cloud/exports/${id}`);
  expect(deleted.status).toBe(200);
  expect(stored()).not.toContain(`/cloud/data/${row?.objectKey}`);
});

test("an expired export loses its object and an unreachable bucket leaves it ready for the next tick", async () => {
  const owner = await seededVendor(harness);
  const keys = await keyPair();
  const created = await harness.request(owner, "POST", "/v1/cloud/exports", {
    scope: "both",
    recipient: keys.recipient,
  });
  const id = (created.json as { id: string }).id;
  await runExportTick(harness.apiDeps);
  const [row] = await harness.db.select().from(dataExports).where(eq(dataExports.id, id));
  expect(stored()).toContain(`/cloud/data/${row?.objectKey}`);
  harness.clock.set(addDays(harness.clock.now(), 8));
  const reachable = harness.deps.outbound;
  Object.assign(harness.deps, {
    outbound: {
      fetch: async () => {
        throw new Error("the bucket is down");
      },
    },
  });
  await runExportTick(harness.apiDeps);
  expect((await harness.db.select().from(dataExports).where(eq(dataExports.id, id)))[0]?.status).toBe("ready");
  Object.assign(harness.deps, { outbound: reachable });
  await runExportTick(harness.apiDeps);
  expect((await harness.db.select().from(dataExports).where(eq(dataExports.id, id)))[0]?.status).toBe("expired");
  expect(stored()).not.toContain(`/cloud/data/${row?.objectKey}`);
});

test("an import is kept in the bucket, unpacked from there and removed when it is canceled", async () => {
  const source = await seededVendor(harness);
  const created = await harness.request(source, "POST", "/v1/cloud/exports", { scope: "both", passphrase: PASSPHRASE });
  const exportId = (created.json as { id: string }).id;
  await runExportTick(harness.apiDeps);
  const download = await harness.app.request(`http://localhost/v1/cloud/exports/${exportId}/download`, {
    headers: await harness.credentialHeaders(source),
  });
  const bytes = new Uint8Array(await download.arrayBuffer());
  const target = harness.principal();
  await harness.preparePrincipal(target);
  const uploaded = await uploadExport(harness, target, bytes, { passphrase: PASSPHRASE });
  const report = uploaded.json.report as { tables: Record<string, { rows: number }> };
  expect(Object.keys(report.tables)).toContain("licenses");
  expect(stored().filter((key) => key.includes(target.vendorId))).toEqual([]);

  const { userId } = await ensureTenantMember(harness.sql, { vendorId: target.vendorId, role: "owner" });
  const files = await dataFiles(harness.deps);
  for (const [index, importId] of [`imp_${"B".repeat(26)}`, `imp_${"C".repeat(26)}`].entries()) {
    await harness.db.insert(dataImports).values({
      id: importId,
      vendorId: target.vendorId,
      source: "marquekey",
      scope: "test",
      status: "ready",
      createdAt: harness.clock.now(),
      createdBy: userId,
    });
    await files.putBytes(importKey(target.vendorId, importId), new Uint8Array([index]));
    await files.putBytes(snapshotKey(target.vendorId, importId), new Uint8Array([index]));
  }
  expect(stored().filter((key) => key.includes(target.vendorId))).toHaveLength(4);
  expect((await harness.request(target, "DELETE", `/v1/cloud/imports/imp_${"B".repeat(26)}`)).status).toBe(200);
  expect(stored().filter((key) => key.includes(target.vendorId))).toHaveLength(2);
  harness.clock.set(addDays(harness.clock.now(), 8));
  await runExportTick(harness.apiDeps);
  expect(stored().filter((key) => key.includes(target.vendorId))).toEqual([]);

  await files.putBytes(`${target.vendorId}/left.age`, new Uint8Array([9]));
  await files.removePrefix(`${target.vendorId}/`);
  expect(stored().filter((key) => key.includes(target.vendorId))).toEqual([]);
});
