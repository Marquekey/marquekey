import { afterEach, expect, test } from "bun:test";
import { execFile, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readdir, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Readable } from "node:stream";
import { promisify } from "node:util";
import { createZstdCompress } from "node:zlib";
import { createDb } from "@marquekey/db";
import { dataExports, dataImports } from "@marquekey/db/cloud-data";
import { memberships } from "@marquekey/db/members";
import { instanceSettings } from "@marquekey/db/settings";
import { makeDataExport } from "@marquekey/db/testing/cloud-data.factory";
import { ensureTenantMember } from "@marquekey/db/testing/users.factory";
import { addDays, addMinutes } from "@marquekey/platform/time";
import { Encrypter } from "age-encryption";
import { and, eq, inArray, sql } from "drizzle-orm";
import { webStream } from "../infra/files.ts";
import { instanceSetting } from "../infra/settings.ts";
import { eventsOf, fixtureContextOf } from "../infra/testing/fixtures.ts";
import { type TestPrincipal, useHarness } from "../infra/testing.ts";
import { ArchiveError, openArchive, sealArchive } from "./cloud-data.archive.ts";
import { runExport, runExportTick } from "./cloud-data.export.ts";
import { withUnpackSlot } from "./cloud-data.import.ts";
import { importKey, vendorDirectory, workDirectory } from "./cloud-data.service.ts";
import { blockerCodes, exportOf, keyPair, uploadExport } from "./testing/cloud-data.fixtures.ts";

const onDisk = (key: string) => join(harness.deps.exports.directory, key);
const harness = useHarness("cloud_data_lifecycle");
const PASSPHRASE = "correct horse battery staple";
const SETTING_KEYS = [
  "dataImports.maxUncompressedMegabytes",
  "dataImports.maxReadyPerVendor",
  "dataImports.uploadsPerHour",
  "dataImports.maxConcurrent",
] as const;

afterEach(async () => {
  await harness.db.delete(instanceSettings).where(inArray(instanceSettings.key, [...SETTING_KEYS]));
});

async function setSetting(key: (typeof SETTING_KEYS)[number], value: number) {
  await harness.db
    .insert(instanceSettings)
    .values({ key, value, updatedAt: harness.clock.now() })
    .onConflictDoUpdate({ target: instanceSettings.key, set: { value } });
}

async function sealedBytes(content: Uint8Array): Promise<Uint8Array> {
  const encrypter = new Encrypter();
  encrypter.setPassphrase(PASSPHRASE);
  const compressed = webStream(Readable.from([content]).pipe(createZstdCompress()));
  const encrypted = await encrypter.encrypt(compressed);
  return new Uint8Array(await new Response(encrypted).arrayBuffer());
}

async function exportRow(owner: TestPrincipal) {
  const [row] = await harness.db.select().from(dataExports).where(eq(dataExports.vendorId, owner.vendorId));
  if (!row) {
    throw new Error("no export");
  }
  return row;
}

async function requestedExport() {
  const owner = harness.principal();
  await harness.preparePrincipal(owner);
  const keys = await keyPair();
  const created = await harness.request(owner, "POST", "/v1/cloud/exports", {
    scope: "test",
    recipient: keys.recipient,
  });
  expect(created.status).toBe(201);
  return owner;
}

test("an export cut while running is taken again after its lease and fails with its error after the last attempt", async () => {
  const owner = await requestedExport();
  await harness.db
    .update(dataExports)
    .set({ status: "running", claimedAt: harness.clock.now(), attempts: 1 })
    .where(eq(dataExports.vendorId, owner.vendorId));
  await runExportTick(harness.apiDeps);
  expect((await exportRow(owner)).status).toBe("running");
  harness.clock.set(addMinutes(harness.clock.now(), 61));
  await runExportTick(harness.apiDeps);
  const rebuilt = await exportRow(owner);
  expect([rebuilt.status, rebuilt.attempts, rebuilt.keyEnc]).toEqual(["ready", 2, null]);

  const again = await requestedExport();
  await harness.db
    .update(dataExports)
    .set({ status: "running", claimedAt: harness.clock.now(), attempts: 2 })
    .where(eq(dataExports.vendorId, again.vendorId));
  harness.clock.set(addMinutes(harness.clock.now(), 61));
  await runExportTick(harness.apiDeps);
  const failed = await exportRow(again);
  expect([failed.status, failed.keyEnc]).toEqual(["failed", null]);
  const [event] = await eventsOf(harness, again.vendorId, "data.export_failed");
  expect(event?.data).toMatchObject({ reason: "the export was interrupted" });
  const next = await harness.request(again, "POST", "/v1/cloud/exports", {
    scope: "test",
    recipient: (await keyPair()).recipient,
  });
  expect(next.status).toBe(201);
});

test("a running export renews its lease while it writes the tables", async () => {
  const owner = await requestedExport();
  const start = harness.clock.now().getTime();
  let ticks = 0;
  const slow = {
    ...harness.apiDeps,
    now: () => {
      ticks += 1;
      return new Date(start + ticks * 60_000);
    },
  };
  await runExportTick(slow);
  const row = await exportRow(owner);
  expect(row.status).toBe("ready");
  expect(row.claimedAt?.getTime() ?? 0).toBeGreaterThan(start + 10 * 60_000);
});

test("an export whose lease another worker took stops without a retry or a failure of its own", async () => {
  const owner = await requestedExport();
  const pending = await exportRow(owner);
  await harness.db
    .update(dataExports)
    .set({ status: "running", claimedAt: harness.clock.now(), attempts: 2 })
    .where(eq(dataExports.id, pending.id));
  const logged: string[] = [];
  await runExport(
    { ...harness.deps, log: (event) => logged.push(event) },
    { ...pending, status: "running", attempts: 1 },
  );
  expect(logged).toEqual(["dataExports.leaseLost"]);
  const row = await exportRow(owner);
  expect([row.status, row.attempts]).toEqual(["running", 2]);
});

test("a running export renews its lease while it seals the archive", async () => {
  const owner = await requestedExport();
  const pending = await exportRow(owner);
  const target = onDisk(`${owner.vendorId}/${pending.id}-1.tar.zst.age`);
  const manifest = join(workDirectory(harness.deps, owner.vendorId, `${pending.id}-1`), "manifest.json");
  await mkdir(dirname(target), { recursive: true });
  execFileSync("mkfifo", [target]);
  const leaseMinutes = await instanceSetting(harness.db, "dataExports.leaseMinutes");
  const leaseRenewals: Array<() => void> = [];
  const realSetInterval = globalThis.setInterval;
  globalThis.setInterval = ((handler: () => void, ms?: number) => {
    if (ms === leaseMinutes * 15_000) {
      leaseRenewals.push(handler);
    }
    return realSetInterval(handler, ms);
  }) as typeof setInterval;
  const later = addMinutes(harness.clock.now(), 30);
  const tick = runExportTick(harness.apiDeps);
  let renewed = false;
  try {
    while (!(await stat(manifest).catch(() => null))) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    harness.clock.set(later);
    for (const renew of leaseRenewals) {
      renew();
    }
    for (let round = 0; round < 50 && !renewed; round += 1) {
      await new Promise((resolve) => setTimeout(resolve, 10));
      renewed = (await exportRow(owner)).claimedAt?.getTime() === later.getTime();
    }
  } finally {
    globalThis.setInterval = realSetInterval;
    await promisify(execFile)("cat", [target]);
    await tick;
    await rm(target, { force: true });
  }
  expect(renewed).toBe(true);
});

test("an export that fails is tried again up to the last attempt and keeps the real error", async () => {
  const owner = await requestedExport();
  const pending = await exportRow(owner);
  for (const attempt of [1, 2]) {
    await mkdir(onDisk(`${owner.vendorId}/${pending.id}-${attempt}.tar.zst.age`), {
      recursive: true,
    });
  }
  await runExportTick(harness.apiDeps);
  const failed = await exportRow(owner);
  expect([failed.status, failed.attempts]).toEqual(["failed", 2]);
  const [event] = await eventsOf(harness, owner.vendorId, "data.export_failed");
  expect(String((event?.data as { reason?: string } | undefined)?.reason)).toContain("EISDIR");
});

test("the tick removes work folders left by a cut process", async () => {
  const owner = harness.principal();
  const left = join(vendorDirectory(harness.deps, owner.vendorId), ".work-exp_left");
  const fresh = join(vendorDirectory(harness.deps, owner.vendorId), ".work-exp_fresh");
  await mkdir(left, { recursive: true });
  await mkdir(fresh, { recursive: true });
  await writeFile(join(left, "import.tar"), "partial");
  const old = addMinutes(harness.clock.now(), -120);
  await utimes(left, old, old);
  const now = harness.clock.now();
  await utimes(fresh, now, now);
  await runExportTick(harness.apiDeps);
  expect(await stat(left).catch(() => null)).toBeNull();
  expect((await stat(fresh)).isDirectory()).toBe(true);
});

test("an export that unpacks above the setting is refused without writing it whole", async () => {
  await setSetting("dataImports.maxUncompressedMegabytes", 1);
  const owner = harness.principal();
  await harness.preparePrincipal(owner);
  const bomb = await sealedBytes(new Uint8Array(8 * 1024 * 1024));
  expect(bomb.length).toBeLessThan(64 * 1024);
  const refused = await uploadExport(harness, owner, bomb, { passphrase: PASSPHRASE });
  expect(refused.status).toBe(422);
  expect(refused.json.report).toMatchObject({
    blockers: [{ code: "unreadable", detail: "the export unpacks to more than the allowed size" }],
  });
  const left = await readdir(vendorDirectory(harness.deps, owner.vendorId)).catch(() => []);
  expect(left).toEqual([]);
});

test("when every unpack slot of the instance is taken an upload answers imports_busy and leaves no file", async () => {
  await setSetting("dataImports.maxConcurrent", 1);
  const owner = harness.principal();
  await harness.preparePrincipal(owner);
  const bytes = new Uint8Array([1, 2, 3]);
  await harness.db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('data_imports:unpack'), 0)`);
    const busy = await uploadExport(harness, owner, bytes, { passphrase: PASSPHRASE });
    expect([busy.status, busy.json.code]).toEqual([503, "imports_busy"]);
  });
  expect(await readdir(vendorDirectory(harness.deps, owner.vendorId)).catch(() => [])).toEqual([]);
  const free = await uploadExport(harness, owner, bytes, { passphrase: PASSPHRASE });
  expect([free.status, blockerCodes(free.json)]).toEqual([422, ["unreadable"]]);
});

test("an unpack slot holds no connection of the API pool while its import works", async () => {
  const pool = createDb(harness.deps.config.DATABASE_URL, { max: 1 });
  try {
    const deps = { ...harness.deps, db: pool.db };
    const work = withUnpackSlot(deps, async () => {
      const [row] = await pool.db.execute<{ one: number }>(sql`select 1 as one`);
      return row?.one;
    });
    const stuck = new Promise((resolve) => setTimeout(() => resolve("stuck"), 5_000));
    expect(await Promise.race([work, stuck])).toBe(1);
  } finally {
    await pool.close();
  }
});

test("a row longer than the parse limit stops the reading instead of growing without end", async () => {
  const work = await mkdtemp(join(tmpdir(), "cloud-data-lines-"));
  try {
    const line = Buffer.alloc(9 * 1024 * 1024, 0x61);
    await writeFile(join(work, "products.jsonl"), line);
    const keys = await keyPair();
    const target = join(work, "export.age");
    await sealArchive({
      work,
      key: { recipient: keys.recipient },
      target,
      manifest: {
        formatVersion: 1,
        kind: "marquekey-vendor-export",
        exportId: "exp_lines",
        vendorId: "ven_lines",
        vendorSlug: "lines",
        scope: "both",
        schemaVersion: 0,
        createdAt: harness.clock.now().toISOString(),
        tables: { products: { rows: 0, sha256: createHash("sha256").update(line).digest("hex") } },
      },
    });
    const opened = join(work, "opened");
    await mkdir(opened);
    const archive = await openArchive(target, { identity: keys.identity }, opened, { maxBytes: 64 * 1024 * 1024 });
    const read = async () => {
      for await (const _ of archive.lines("products")) {
        break;
      }
    };
    await expect(read()).rejects.toBeInstanceOf(ArchiveError);
  } finally {
    await rm(work, { recursive: true, force: true });
  }
});

test("validated imports wait a limited time, a vendor keeps a limited number and uploads are rate limited", async () => {
  const owner = harness.principal();
  await harness.preparePrincipal(owner);
  await setSetting("dataImports.maxReadyPerVendor", 1);
  const bytes = new Uint8Array([1, 2, 3]);
  const first = await uploadExport(harness, owner, bytes, { passphrase: PASSPHRASE });
  expect([first.status, blockerCodes(first.json)]).toEqual([422, ["unreadable"]]);
  await harness.db
    .update(dataImports)
    .set({ status: "ready" })
    .where(eq(dataImports.id, String(first.json.importId)));
  await writeFile(onDisk(importKey(owner.vendorId, String(first.json.importId))), bytes);
  const second = await uploadExport(harness, owner, bytes, { passphrase: PASSPHRASE });
  expect([second.status, second.json.code]).toEqual([409, "imports_pending"]);

  harness.clock.set(addDays(harness.clock.now(), 8));
  await runExportTick(harness.apiDeps);
  const [expired] = await harness.db
    .select()
    .from(dataImports)
    .where(eq(dataImports.id, String(first.json.importId)));
  expect(expired?.status).toBe("expired");
  expect(await stat(onDisk(importKey(owner.vendorId, String(first.json.importId)))).catch(() => null)).toBeNull();

  await setSetting("dataImports.uploadsPerHour", 1);
  const other = harness.principal();
  await harness.preparePrincipal(other);
  const allowed = await uploadExport(harness, other, new Uint8Array([1, 2, 3]), { passphrase: PASSPHRASE });
  expect(allowed.status).toBe(422);
  const limited = await uploadExport(harness, other, new Uint8Array([1, 2, 3]), { passphrase: PASSPHRASE });
  expect([limited.status, limited.json.code]).toEqual([429, "rate_limited"]);
});

test("the owner cancels a pending export, deletes a ready one with its file, and cannot delete a running one", async () => {
  const owner = await requestedExport();
  const pending = await exportRow(owner);
  const canceled = await harness.request(owner, "DELETE", `/v1/cloud/exports/${pending.id}`);
  expect(canceled.status).toBe(200);
  expect(await harness.db.select().from(dataExports).where(eq(dataExports.id, pending.id))).toEqual([]);

  const keys = await keyPair();
  const ready = await exportOf(harness, owner, keys.recipient);
  const [row] = await harness.db.select().from(dataExports).where(eq(dataExports.id, ready.id));
  const file = onDisk(row?.objectKey ?? "");
  expect((await stat(file)).isFile()).toBe(true);
  const admin = { ...owner, role: "admin" as const, userId: undefined };
  expect((await harness.request(admin, "DELETE", `/v1/cloud/exports/${ready.id}`)).status).toBe(403);
  const deleted = await harness.request(owner, "DELETE", `/v1/cloud/exports/${ready.id}`);
  expect(deleted.status).toBe(200);
  expect(await stat(file).catch(() => null)).toBeNull();
  const [event] = await eventsOf(harness, owner.vendorId, "data.export_deleted");
  expect(event?.data).toMatchObject({ status: expect.any(String) });

  const { userId } = await ensureTenantMember(harness.sql, { vendorId: owner.vendorId, role: "owner" });
  const running = await makeDataExport(
    fixtureContextOf(harness, "cloud-data-lifecycle", { vendorId: owner.vendorId }),
    {
      requestedBy: userId,
      status: "running",
      claimedAt: harness.clock.now(),
    },
  );
  const busy = await harness.request(owner, "DELETE", `/v1/cloud/exports/${running.id}`);
  expect([busy.status, (busy.json as { code: string }).code]).toEqual([409, "export_in_progress"]);
});

test("a credential that cannot act in live neither lists nor downloads an export with live data", async () => {
  const owner = harness.principal();
  await harness.preparePrincipal(owner);
  const keys = await keyPair();
  const ready = await exportOf(harness, owner, keys.recipient);
  const withoutFactors = await harness.createUser({ vendorId: owner.vendorId, role: "owner" });
  await harness.db
    .update(memberships)
    .set({ isVendorCreator: true })
    .where(and(eq(memberships.vendorId, owner.vendorId), eq(memberships.userId, withoutFactors.userId)));
  const deferred: TestPrincipal = { ...owner, mode: "test", userId: withoutFactors.userId, hasSecondFactor: false };
  const refused: TestPrincipal[] = [
    deferred,
    { ...owner, mode: "test", credential: "cli", modeMax: "test" },
    { ...owner, mode: "test", credential: "api_key", scopes: ["exports:read"] },
  ];
  await harness.db
    .insert(instanceSettings)
    .values({ key: "instance.profile", value: "cloud", updatedAt: harness.clock.now() })
    .onConflictDoUpdate({ target: instanceSettings.key, set: { value: "cloud" } });
  try {
    const listed = await harness.request(deferred, "GET", "/v1/cloud/exports");
    expect(listed.status).toBe(200);
    expect((listed.json as { data: { id: string }[] }).data.map((row) => row.id)).not.toContain(ready.id);
    for (const principal of refused) {
      const download = await harness.app.request(`http://localhost/v1/cloud/exports/${ready.id}/download`, {
        headers: await harness.credentialHeaders(principal),
      });
      expect([download.status, ((await download.json()) as { code: string }).code]).toEqual([422, "mode_mismatch"]);
    }
  } finally {
    await harness.db.delete(instanceSettings).where(eq(instanceSettings.key, "instance.profile"));
  }
});

test("the owner cancels an import that was not applied and its file goes away; an applied one stays", async () => {
  const owner = harness.principal();
  await harness.preparePrincipal(owner);
  const bytes = new Uint8Array([1, 2, 3]);
  const uploaded = await uploadExport(harness, owner, bytes, { passphrase: PASSPHRASE });
  const id = String(uploaded.json.importId);
  await harness.db.update(dataImports).set({ status: "ready" }).where(eq(dataImports.id, id));
  await writeFile(onDisk(importKey(owner.vendorId, id)), bytes);
  const canceled = await harness.request(owner, "DELETE", `/v1/cloud/imports/${id}`);
  expect(canceled.status).toBe(200);
  expect(await stat(onDisk(importKey(owner.vendorId, id))).catch(() => null)).toBeNull();
  expect(await harness.db.select().from(dataImports).where(eq(dataImports.id, id))).toEqual([]);
  expect((await eventsOf(harness, owner.vendorId, "data.import_canceled")).length).toBe(1);

  const { userId } = await ensureTenantMember(harness.sql, { vendorId: owner.vendorId, role: "owner" });
  const [applied] = await harness.db
    .insert(dataImports)
    .values({
      id: `imp_${"A".repeat(26)}`,
      vendorId: owner.vendorId,
      source: "csv",
      scope: "test",
      status: "applied",
      createdBy: userId,
    })
    .returning();
  const refused = await harness.request(owner, "DELETE", `/v1/cloud/imports/${applied?.id}`);
  expect([refused.status, (refused.json as { code: string }).code]).toEqual([409, "invalid_transition"]);
  expect(
    await harness.db
      .select()
      .from(dataImports)
      .where(and(eq(dataImports.vendorId, owner.vendorId), eq(dataImports.status, "applied"))),
  ).toHaveLength(1);
});
