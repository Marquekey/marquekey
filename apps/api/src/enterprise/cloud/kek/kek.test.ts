import { expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { auditExportParts } from "@marquekey/db/enterprise/audit";
import { resellerIssuers } from "@marquekey/db/enterprise/resellers";
import { events } from "@marquekey/db/events";
import { resellers } from "@marquekey/db/resellers";
import { instanceSettings } from "@marquekey/db/settings";
import { makeAuditExport, makeAuditExportPart } from "@marquekey/db/testing/audit.factory";
import { createFixtureContext, fixtureId, seededRandom } from "@marquekey/db/testing/fixtures";
import { makeVendor } from "@marquekey/db/testing/vendors.factory";
import { makeWebhook } from "@marquekey/db/testing/webhooks.factory";
import { vendorKek, vendors } from "@marquekey/db/vendors";
import { webhooks } from "@marquekey/db/webhooks";
import { and, asc, eq, inArray, like } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import { type Deps, scopeOf } from "../../../infra/context.ts";
import { KeyEncryptionKeys, SecretBox, SecretUnavailableError } from "../../../infra/crypto.ts";
import { type PgLauncher, pgDumper } from "../../../infra/database-dump.ts";
import { discoverIsolationSeeds, runConcurrently, runIsolationSeeds, useHarness } from "../../../infra/testing.ts";
import { activeSigner } from "../../../trust/trust.sign.ts";
import { webhookSecretAad } from "../../../webhooks/webhooks.service.ts";
import { auditExportPartAad } from "../../audit/audit.exports.ts";
import { SEALED_COLUMNS, type SealedColumn, type SealedRow } from "./kek.columns.ts";
import { deleteVendorDataKeys } from "./kek.delete.ts";
import { finishDekRotation, runDekRotation, startDekRotation, vendorEncryptedColumns } from "./kek.rotate.ts";

const harness = useHarness("cloud_kek", []);
const random = seededRandom("cloud-kek");
const DAY_MS = 86_400_000;
const CACHE_SECONDS = 600;
const POSTGRES_TOOLS_IMAGE = "postgres:18-alpine";

function depsWithLog() {
  const logged: string[] = [];
  const deps: Deps = { ...harness.deps, log: (event: string) => logged.push(event) };
  return { deps, logged };
}

async function setSetting(key: string, value: unknown) {
  await harness.db
    .insert(instanceSettings)
    .values({ key, value })
    .onConflictDoUpdate({ target: instanceSettings.key, set: { value } });
}

async function vendor() {
  const vendorId = fixtureId(random, "ven_");
  const ctx = createFixtureContext(harness.sql, { seed: vendorId, tenant: { vendorId } });
  await makeVendor(ctx);
  return { vendorId, ctx };
}

async function webhookOf(ctx: ReturnType<typeof createFixtureContext>, plaintext: string) {
  const id = fixtureId(random, "wh_");
  const scope = { vendorId: ctx.tenant.vendorId, mode: ctx.tenant.mode, id };
  const secretEnc = await harness.deps.secrets.seal(
    harness.db,
    { vendorId: ctx.tenant.vendorId },
    plaintext,
    webhookSecretAad(scope),
  );
  await makeWebhook(ctx, { id, secretEnc });
  return id;
}

async function keysOf(vendorId: string) {
  return harness.db
    .select({ version: vendorKek.version, status: vendorKek.status })
    .from(vendorKek)
    .where(eq(vendorKek.vendorId, vendorId))
    .orderBy(asc(vendorKek.version));
}

async function sealedRows(column: SealedColumn, vendorId: string): Promise<SealedRow[]> {
  return harness.db
    .select()
    .from(column.table)
    .where(and(eq(column.vendorId, vendorId), like(column.value, "v2.%")));
}

function rowName(column: SealedColumn, row: SealedRow) {
  return `${column.name}:${column.key.map(({ field }) => String(row[field])).join(":")}`;
}

async function resellerSignatures(vendorId: string) {
  const issuers = await harness.db
    .select({
      productId: resellerIssuers.productId,
      mode: resellerIssuers.mode,
      resellerId: resellerIssuers.resellerId,
    })
    .from(resellerIssuers)
    .innerJoin(
      resellers,
      and(
        eq(resellers.vendorId, resellerIssuers.vendorId),
        eq(resellers.productId, resellerIssuers.productId),
        eq(resellers.mode, resellerIssuers.mode),
        eq(resellers.id, resellerIssuers.resellerId),
      ),
    )
    .where(
      and(
        eq(resellerIssuers.vendorId, vendorId),
        eq(resellerIssuers.status, "active"),
        eq(resellers.status, "active"),
        eq(resellers.topology, "tenant"),
      ),
    );
  const message = new TextEncoder().encode("rotation");
  const verified: boolean[] = [];
  for (const issuer of issuers) {
    const scope = scopeOf({ vendorId, productId: issuer.productId, mode: issuer.mode });
    const signer = await harness.db.transaction((tx) => activeSigner(harness.deps, tx, scope, issuer.resellerId));
    const publicKey = await crypto.subtle.importKey(
      "raw",
      Buffer.from(await signer.key.publicKey(), "base64url"),
      "Ed25519",
      false,
      ["verify"],
    );
    const signature = new Uint8Array(await signer.key.sign(message));
    verified.push(await crypto.subtle.verify("Ed25519", publicKey, signature, message));
  }
  return verified;
}

async function openedSecrets(vendorId: string) {
  const opened = new Map<string, { plaintext: string; version: string }>();
  for (const column of SEALED_COLUMNS) {
    for (const row of await sealedRows(column, vendorId)) {
      const sealed = String(row[column.field]);
      const plaintext = await harness.deps.secrets.open(harness.db, { vendorId }, sealed, column.aad(row));
      opened.set(rowName(column, row), { plaintext, version: sealed.split(".")[1] ?? "" });
    }
  }
  return opened;
}

test("every encrypted column of a vendor table is re-encrypted by the rotation or has no writer yet", async () => {
  const columns = (await vendorEncryptedColumns(harness.deps)).map(({ table, column }) => `${table}.${column}`).sort();
  const registered = SEALED_COLUMNS.map((column) => column.name).sort();
  expect(new Set(registered).size).toBe(registered.length);
  expect(registered.every((name) => columns.includes(name))).toBe(true);
  expect(columns.filter((name) => !registered.includes(name))).toEqual([]);
});

test("the rotation re-encrypts every secret of the vendor sealed by the features, with their own AAD, and leaves other vendors alone", async () => {
  const mine = await vendor();
  const other = await vendor();
  const seeds = await discoverIsolationSeeds();
  await runIsolationSeeds(
    harness.sql,
    seeds,
    [
      { label: "mine-test", tenant: { vendorId: mine.vendorId, mode: "test" } },
      { label: "mine-live", tenant: { vendorId: mine.vendorId, mode: "live" } },
      { label: "other", tenant: { vendorId: other.vendorId, mode: "test" } },
    ],
    harness.sealForFixtures,
  );
  const before = await openedSecrets(mine.vendorId);
  const otherBefore = await openedSecrets(other.vendorId);
  const columnsSeeded = new Set([...before.keys()].map((name) => name.split(":")[0]));
  expect(columnsSeeded.size).toBeGreaterThanOrEqual(5);
  expect(columnsSeeded.has("audit_export_parts.bytes_enc")).toBe(true);
  expect(columnsSeeded.has("report_runs.bytes_enc")).toBe(true);
  expect([...before.values()].every(({ version }) => version === "1")).toBe(true);
  expect([...columnsSeeded]).toEqual(
    expect.arrayContaining(["reseller_issuers.private_key_enc", "siem_destinations.secret_enc"]),
  );
  const signedBefore = await resellerSignatures(mine.vendorId);
  expect(signedBefore.length).toBeGreaterThan(0);

  const { deps, logged } = depsWithLog();
  const priorVersions = (await keysOf(mine.vendorId)).map((key) => key.version);
  const next = Math.max(...priorVersions) + 1;
  expect(await startDekRotation(deps, mine.vendorId)).toEqual({ retiringVersion: 1, version: next });
  expect(await startDekRotation(deps, mine.vendorId)).toBe("in_progress");
  expect(await finishDekRotation(deps, mine.vendorId)).toBe("pending");
  expect((await keysOf(mine.vendorId)).filter((key) => key.status !== "destroyed")).toEqual([
    { version: 1, status: "retiring" },
    { version: next, status: "active" },
  ]);
  harness.clock.advance(CACHE_SECONDS * 1000);
  expect(await finishDekRotation(deps, mine.vendorId)).toBe("destroyed");
  expect(logged.filter((event) => event.startsWith("cloud.dek"))).toEqual([]);

  const after = await openedSecrets(mine.vendorId);
  expect([...after.keys()].sort()).toEqual([...before.keys()].sort());
  for (const [name, { plaintext, version }] of after) {
    expect(version).toBe(String(next));
    expect(plaintext).toBe(before.get(name)?.plaintext ?? "");
  }
  expect(await openedSecrets(other.vendorId)).toEqual(otherBefore);
  expect(await resellerSignatures(mine.vendorId)).toEqual(signedBefore.map(() => true));
  expect((await keysOf(mine.vendorId)).filter((key) => key.version === 1 || key.version === next)).toEqual([
    { version: 1, status: "destroyed" },
    { version: next, status: "active" },
  ]);
  const recorded = await harness.db
    .select({ action: events.action, data: events.data })
    .from(events)
    .where(and(eq(events.vendorId, mine.vendorId), inArray(events.action, ["data_key.rotated", "data_key.destroyed"])))
    .orderBy(asc(events.at), asc(events.id));
  expect(recorded).toEqual([
    { action: "data_key.rotated", data: { retiringVersion: 1, version: next } },
    { action: "data_key.destroyed", data: { version: 1 } },
  ]);
});

test("the rotation of whole sealed files brings one sealed value at a time, never a batch of them", async () => {
  const { vendorId, ctx } = await vendor();
  for (let index = 0; index < 3; index++) {
    const id = fixtureId(random, "aex_");
    const part = { auditExportId: id, seq: 0, isLast: true };
    const bytesEnc = await harness.deps.secrets.seal(
      harness.db,
      { vendorId },
      `{"n":${index}}\n`,
      auditExportPartAad(part),
    );
    await makeAuditExport(ctx, { id, status: "ready", fileSha256: "0".repeat(64) });
    await makeAuditExportPart(ctx, { ...part, bytesEnc });
  }
  const queries: { text: string; params: unknown[] }[] = [];
  const logging = drizzle(harness.config.DATABASE_URL, {
    logger: { logQuery: (text, params) => queries.push({ text, params }) },
  });
  try {
    const deps: Deps = { ...harness.deps, db: logging };
    expect(await startDekRotation(deps, vendorId)).toEqual({ retiringVersion: 1, version: 2 });
    await finishDekRotation(deps, vendorId);
  } finally {
    await logging.$client.end({ timeout: 5 });
  }
  const selectListOf = (text: string) => text.slice("select ".length, text.indexOf(' from "audit_export_parts"'));
  const reads = queries.filter(({ text }) => text.startsWith("select ") && text.includes(' from "audit_export_parts"'));
  const bringsValue = reads.filter(({ text }) => selectListOf(text).includes('"bytes_enc"'));
  expect(reads.length).toBeGreaterThan(bringsValue.length);
  expect(bringsValue.length).toBeGreaterThan(0);
  for (const { text, params } of bringsValue) {
    const limit = /limit \$(\d+)$/.exec(text)?.[1];
    expect([selectListOf(text).split(",").length, params[Number(limit) - 1]]).toEqual([1, 1]);
  }
  const rows = await harness.db.select().from(auditExportParts).where(eq(auditExportParts.vendorId, vendorId));
  expect(rows.map((row) => row.bytesEnc?.startsWith("v2.2."))).toEqual([true, true, true]);
});

test("readers and writers that run during the rotation always open their secret and no write is lost to the compare-and-set", async () => {
  await setSetting("cloud.kek.rotateBatchSize", 10);
  const { vendorId, ctx } = await vendor();
  const ids: string[] = [];
  for (let index = 0; index < 60; index++) {
    ids.push(await webhookOf(ctx, `secret-${index}`));
  }
  const written = new Map<string, string>();
  const scope = { vendorId };
  const aadOf = (id: string) => webhookSecretAad({ vendorId, mode: "test", id });
  expect(await startDekRotation(harness.deps, vendorId)).toEqual({ retiringVersion: 1, version: 2 });

  const results = await runConcurrently(41, async (index) => {
    if (index === 0) {
      return finishDekRotation(harness.deps, vendorId);
    }
    const id = ids[(index * 7) % ids.length] ?? "";
    for (let round = 0; round < 5; round++) {
      const [row] = await harness.db.select().from(webhooks).where(eq(webhooks.id, id));
      const plaintext = await harness.deps.secrets.open(harness.db, scope, row?.secretEnc ?? "", aadOf(id));
      expect(plaintext === written.get(id) || plaintext.startsWith("secret-")).toBe(true);
    }
    if (index % 2 === 0) {
      const value = `rewritten-${index}`;
      await harness.db.transaction(async (tx) => {
        await tx.select().from(webhooks).where(eq(webhooks.id, id)).for("update");
        const sealed = await harness.deps.secrets.seal(tx, scope, value, aadOf(id));
        await tx.update(webhooks).set({ secretEnc: sealed }).where(eq(webhooks.id, id));
        written.set(id, value);
      });
    }
    return "done";
  });
  expect(results.filter((result) => result.status === "rejected")).toEqual([]);

  harness.clock.advance(CACHE_SECONDS * 1000);
  expect(await finishDekRotation(harness.deps, vendorId)).toBe("destroyed");
  const rows = await harness.db.select().from(webhooks).where(eq(webhooks.vendorId, vendorId));
  expect(rows).toHaveLength(ids.length);
  for (const row of rows) {
    expect(row.secretEnc.startsWith("v2.2.")).toBe(true);
    const expected = written.get(row.id) ?? `secret-${ids.indexOf(row.id)}`;
    expect(await harness.deps.secrets.open(harness.db, scope, row.secretEnc, aadOf(row.id))).toBe(expected);
  }
  await setSetting("cloud.kek.rotateBatchSize", 500);
});

test("a row that does not open keeps the old data key alive and is logged without its value", async () => {
  const { vendorId, ctx } = await vendor();
  await webhookOf(ctx, "good");
  const broken = await webhookOf(ctx, "moved");
  const [row] = await harness.db.select().from(webhooks).where(eq(webhooks.id, broken));
  const swapped = await harness.deps.secrets.seal(harness.db, { vendorId }, "wrong aad", "webhooks:other");
  await harness.db
    .update(webhooks)
    .set({ secretEnc: swapped })
    .where(eq(webhooks.id, row?.id ?? ""));
  const { deps, logged } = depsWithLog();
  await startDekRotation(deps, vendorId);
  harness.clock.advance(CACHE_SECONDS * 1000);
  expect(await finishDekRotation(deps, vendorId)).toBe("pending");
  expect(logged).toContain("cloud.dek.rotate.row_failed");
  expect(logged).toContain("cloud.dek.rotate.pending");
  expect((await keysOf(vendorId)).map((key) => key.status)).toEqual(["retiring", "active"]);
});

test("the job only runs in the cloud profile and rotates the data keys older than cloud.kek.rotationDays", async () => {
  const { vendorId, ctx } = await vendor();
  await webhookOf(ctx, "kept");
  await setSetting("instance.profile", "selfhosted");
  harness.clock.advance(400 * DAY_MS);
  expect(await runDekRotation(harness.deps)).toEqual({ started: 0, destroyed: 0, pending: 0 });
  await setSetting("instance.profile", "cloud");
  await setSetting("cloud.kek.rotationDays", 365);
  const first = await runDekRotation(harness.deps);
  expect(first.started).toBeGreaterThanOrEqual(1);
  expect((await keysOf(vendorId)).map((key) => key.status)).toEqual(["retiring", "active"]);
  harness.clock.advance(CACHE_SECONDS * 1000);
  await runDekRotation(harness.deps);
  expect((await keysOf(vendorId)).map((key) => key.status)).toEqual(["destroyed", "active"]);
  const second = await runDekRotation(harness.deps);
  expect(second.started).toBe(0);
  await setSetting("instance.profile", "selfhosted");
});

class CountingKeys extends KeyEncryptionKeys {
  unwraps = 0;

  override unwrap(sealed: string, aad: string, options: { currentOnly?: boolean } = {}) {
    this.unwraps += 1;
    return super.unwrap(sealed, aad, options);
  }
}

test("an unwrapped data key stays in memory for cloud.kek.dekCacheSeconds and forget drops it", async () => {
  const keys = new CountingKeys(harness.config.MARQUEKEY_KEK);
  const box = new SecretBox(keys, harness.clock.now);
  const { vendorId } = await vendor();
  const scope = { vendorId };
  const sealed = await box.seal(harness.db, scope, "value", "aad");
  await box.open(harness.db, scope, sealed, "aad");
  expect(keys.unwraps).toBe(1);
  harness.clock.advance((CACHE_SECONDS - 1) * 1000);
  await box.open(harness.db, scope, sealed, "aad");
  expect(keys.unwraps).toBe(1);
  harness.clock.advance(1000);
  await box.open(harness.db, scope, sealed, "aad");
  expect(keys.unwraps).toBe(2);
  box.forget({ vendorId: `${vendorId}X` });
  await box.open(harness.db, scope, sealed, "aad");
  expect(keys.unwraps).toBe(2);
  box.forget(scope);
  await box.open(harness.db, scope, sealed, "aad");
  expect(keys.unwraps).toBe(3);
});

test("an expired data key leaves the memory of the process even if nobody asks for it again", async () => {
  const box = new SecretBox(new KeyEncryptionKeys(harness.config.MARQUEKEY_KEK), harness.clock.now);
  const cached = () => [...(box as unknown as { unwrapped: Map<string, unknown> }).unwrapped.keys()];
  const first = await vendor();
  const second = await vendor();
  await box.seal(harness.db, { vendorId: first.vendorId }, "value", "aad");
  await box.seal(harness.db, { vendorId: second.vendorId }, "value", "aad");
  expect(cached()).toHaveLength(2);
  harness.clock.advance(CACHE_SECONDS * 1000);
  const third = await vendor();
  await box.seal(harness.db, { vendorId: third.vendorId }, "value", "aad");
  expect(cached()).toHaveLength(1);
  expect(cached()[0]).toContain(third.vendorId);
});

test("after lowering cloud.kek.dekCacheSeconds, a newer data key is not served past its own deadline", async () => {
  const keys = new CountingKeys(harness.config.MARQUEKEY_KEK);
  const box = new SecretBox(keys, harness.clock.now);
  await setSetting("cloud.kek.dekCacheSeconds", 3_600);
  const first = await vendor();
  await box.seal(harness.db, { vendorId: first.vendorId }, "a", "aad");
  await setSetting("cloud.kek.dekCacheSeconds", 60);
  const second = await vendor();
  const sealed = await box.seal(harness.db, { vendorId: second.vendorId }, "b", "aad");
  const before = keys.unwraps;
  harness.clock.advance(61 * 1000);
  expect(await box.open(harness.db, { vendorId: second.vendorId }, sealed, "aad")).toBe("b");
  expect(keys.unwraps).toBe(before + 1);
  await setSetting("cloud.kek.dekCacheSeconds", CACHE_SECONDS);
});

test("a clock that goes back does not extend the deadline of a cached data key", async () => {
  const keys = new CountingKeys(harness.config.MARQUEKEY_KEK);
  const box = new SecretBox(keys, harness.clock.now);
  const { vendorId } = await vendor();
  const sealed = await box.seal(harness.db, { vendorId }, "value", "aad");
  expect(keys.unwraps).toBe(1);
  harness.clock.advance(-3_600 * 1000);
  expect(await box.open(harness.db, { vendorId }, sealed, "aad")).toBe("value");
  expect(keys.unwraps).toBe(2);
  harness.clock.advance(3_600 * 1000);
});

const containerTools: PgLauncher = (tool, args, env) => {
  const isMac = process.platform === "darwin";
  const rewritten = args.map((arg) =>
    isMac ? arg.replace(/@(127\.0\.0\.1|localhost)([:/])/, "@host.docker.internal$2") : arg,
  );
  return {
    command: "docker",
    args: [
      "run",
      "--rm",
      "-i",
      ...(isMac ? [] : ["--network", "host"]),
      ...Object.keys(env).flatMap((name) => ["-e", name]),
      POSTGRES_TOOLS_IMAGE,
      tool,
      ...rewritten,
    ],
    env: { PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin", ...env },
  };
};

async function dataKeysInBackup(): Promise<string> {
  const run = pgDumper(containerTools).dump(harness.config.DATABASE_URL, 120_000);
  const archive = Buffer.from(await new Response(run.stream).arrayBuffer());
  await run.done;
  const restore = spawn("docker", [
    "run",
    "--rm",
    "-i",
    POSTGRES_TOOLS_IMAGE,
    "pg_restore",
    "--data-only",
    "--table=vendor_kek",
    "--file=-",
  ]);
  const chunks: Buffer[] = [];
  restore.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
  const exited = new Promise<number | null>((resolve) => restore.on("close", resolve));
  restore.stdin.end(archive);
  expect(await exited).toBe(0);
  return Buffer.concat(chunks).toString("utf8");
}

test("deleting a vendor removes its data keys from the database, so a backup taken afterwards does not have them", async () => {
  const deleted = await vendor();
  const kept = await vendor();
  const id = await webhookOf(deleted.ctx, "gone");
  await webhookOf(kept.ctx, "kept");
  await expect(
    harness.db.transaction((tx) => deleteVendorDataKeys(tx, harness.deps.secrets, deleted.vendorId)),
  ).rejects.toThrow("only a vendor being deleted loses its data keys");
  await harness.db.update(vendors).set({ status: "deleting" }).where(eq(vendors.id, deleted.vendorId));
  const [row] = await harness.db.select().from(webhooks).where(eq(webhooks.id, id));
  const count = await harness.db.transaction((tx) => deleteVendorDataKeys(tx, harness.deps.secrets, deleted.vendorId));
  expect(count).toBe(1);
  expect(await keysOf(deleted.vendorId)).toEqual([]);
  await expect(
    harness.deps.secrets.open(
      harness.db,
      { vendorId: deleted.vendorId },
      row?.secretEnc ?? "",
      webhookSecretAad({ vendorId: deleted.vendorId, mode: "test", id }),
    ),
  ).rejects.toBeInstanceOf(SecretUnavailableError);

  const backup = await dataKeysInBackup();
  expect(backup).not.toContain(deleted.vendorId);
  expect(backup).toContain(kept.vendorId);
}, 180_000);
