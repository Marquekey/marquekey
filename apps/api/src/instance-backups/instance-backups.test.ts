import { afterAll, expect, test } from "bun:test";
import { createHmac, createPrivateKey, createPublicKey, sign, verify } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDb } from "@marquekey/db";
import { events } from "@marquekey/db/events";
import { instanceKek, instanceSecrets } from "@marquekey/db/instance";
import {
  instanceBackupCopies,
  instanceBackupDestinations,
  instanceBackups,
  instanceRecoveryKeys,
} from "@marquekey/db/instance-backups";
import { instanceSettings } from "@marquekey/db/settings";
import { fixtureId, generateEd25519KeyPair, seededRandom } from "@marquekey/db/testing/fixtures";
import { fixtureSealed } from "@marquekey/db/testing/values";
import { generateX25519Identity, identityToRecipient } from "age-encryption";
import { eq, inArray } from "drizzle-orm";
import { loadConfig } from "../infra/config.ts";
import type { Deps } from "../infra/context.ts";
import type { DatabaseDumper } from "../infra/database-dump.ts";
import { createDeps } from "../infra/deps.ts";
import { silentLog } from "../infra/logger.ts";
import { createOutboundHttp, isPrivateAddress, type OutboundNetwork } from "../infra/outbound-http.ts";
import { type TestPrincipal, useHarness } from "../infra/testing.ts";
import { readInstanceSecret, writeInstanceSecret } from "../instance-secrets/instance-secrets.service.ts";
import { testDestination } from "../storage-destinations/storage-destinations.service.ts";
import { encryptBytes, generateAgeIdentity } from "./instance-backups.age.ts";
import { buildArchive, openArchive, renderEnvironment } from "./instance-backups.archive.ts";
import { manifestKeyFrom, signManifest } from "./instance-backups.manifest.ts";
import { isSigningPaused, markRestored, openBackupFile, restoreDatabase } from "./instance-backups.restore.ts";
import { applyRetention, archivePath, executeBackup, queueBackup, runBackupTick } from "./instance-backups.run.ts";
import { listTar, writeTar } from "./instance-backups.tar.ts";
import { jsonDumper } from "./instance-backups.test-dumper.ts";

const harness = useHarness("instance_backups");
const random = seededRandom("instance-backups");
const operator: TestPrincipal = {
  vendorId: fixtureId(random, "ven_"),
  mode: "test",
  resellerId: null,
  isOperator: true,
};
const directories: string[] = [];

afterAll(async () => {
  for (const directory of directories) {
    await rm(directory, { recursive: true, force: true });
  }
});

async function scratch() {
  const directory = await mkdtemp(join(tmpdir(), "marquekey-backups-"));
  directories.push(directory);
  return directory;
}

interface FakeS3 {
  objects: Map<string, Buffer>;
  uploads: Map<string, string>;
  aborted: string[];
  port: number;
  unsigned: number;
}

async function fakeS3(): Promise<FakeS3> {
  const state: FakeS3 = { objects: new Map(), uploads: new Map(), aborted: [], port: 0, unsigned: 0 };
  const read = async (request: IncomingMessage) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) {
      chunks.push(chunk as Buffer);
    }
    return Buffer.concat(chunks);
  };
  const server = createServer(async (request, response) => {
    const url = new URL(request.url ?? "/", "http://s3.lan.test");
    if (!String(request.headers.authorization ?? "").startsWith("AWS4-HMAC-SHA256 Credential=AKIATEST/")) {
      state.unsigned++;
      response.writeHead(403).end("<Error>denied</Error>");
      return;
    }
    const key = decodeURIComponent(url.pathname);
    const uploadId = url.searchParams.get("uploadId");
    if (request.method === "DELETE" && uploadId) {
      state.aborted.push(uploadId);
      state.uploads.delete(uploadId);
      response.writeHead(204).end();
      return;
    }
    if (request.method === "GET" && url.searchParams.has("uploads")) {
      const prefix = url.searchParams.get("prefix") ?? "";
      const items = [...state.uploads.entries()]
        .filter(([, name]) => name.startsWith(prefix))
        .map(([id, name]) => `<Upload><Key>${name}</Key><UploadId>${id}</UploadId></Upload>`)
        .join("");
      response.writeHead(200).end(`<ListMultipartUploadsResult>${items}</ListMultipartUploadsResult>`);
      return;
    }
    if (request.method === "PUT") {
      state.objects.set(key, await read(request));
      response.writeHead(200, { etag: '"x"' }).end();
      return;
    }
    if (request.method === "DELETE") {
      state.objects.delete(key);
      response.writeHead(204).end();
      return;
    }
    if (url.searchParams.get("list-type") === "2") {
      const prefix = `${key}/${url.searchParams.get("prefix") ?? ""}`;
      const keys = [...state.objects.keys()].filter((name) => name.startsWith(prefix));
      const items = keys
        .map(
          (name) =>
            `<Contents><Key>${name.slice(key.length + 1)}</Key><Size>${state.objects.get(name)?.length}</Size></Contents>`,
        )
        .join("");
      response.writeHead(200).end(`<ListBucketResult>${items}<IsTruncated>false</IsTruncated></ListBucketResult>`);
      return;
    }
    const body = state.objects.get(key);
    response.writeHead(body ? 200 : 404).end(body ?? "");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  state.port = (server.address() as AddressInfo).port;
  afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));
  return state;
}

function lanNetwork(port: number): OutboundNetwork {
  return {
    resolve: async () => ["10.0.0.5"],
    isAllowed: (address, allowPrivate) => allowPrivate && isPrivateAddress(address),
    connectTo: () => ({ host: "127.0.0.1", port }),
    plainHttpAllowlist: new Set(),
    limits: async () => ({ timeoutMs: 2000, maxBytes: 1024 * 1024, maxRedirects: 0 }),
  };
}

async function backupDeps(options: { port?: number } = {}): Promise<Deps> {
  await harness.db.delete(instanceBackupDestinations);
  return {
    ...harness.deps,
    backups: { directory: await scratch(), dumper: jsonDumper },
    ...(options.port ? { outbound: createOutboundHttp(lanNetwork(options.port)) } : {}),
  };
}

async function saveRecoveryKey() {
  const key = await generateAgeIdentity();
  const response = await harness.request(operator, "PUT", "/v1/recovery-key", {
    recipient: key.recipient,
    manifestKey: manifestKeyFrom(key.identity),
  });
  expect(response.status).toBe(200);
  expect(response.text).not.toContain(manifestKeyFrom(key.identity));
  return key;
}

const fakeDump = (bytes: Uint8Array) => ({
  dump: () => ({
    stream: new ReadableStream<Uint8Array>({
      start: (controller) => {
        controller.enqueue(bytes);
        controller.close();
      },
    }),
    done: Promise.resolve(),
  }),
  restore: async () => {},
});

const ENVIRONMENT = {
  DATABASE_URL: "postgres://marquekey:secret@postgres:5432/marquekey",
  MARQUEKEY_KEK: Buffer.alloc(32, 7).toString("base64"),
  MARQUEKEY_SESSION_SECRET: "s".repeat(40),
  MARQUEKEY_STORE_SECRET: "t".repeat(40),
  MARQUEKEY_PUBLIC_URL: "https://licenses.example.test",
  POSTGRES_PASSWORD: "secret",
  MARQUEKEY_TLS_ASK_SECRET: "u".repeat(40),
};

async function archiveFor(key: { identity: string; recipient: string }, directory: string, backupId = "bkp_test") {
  return buildArchive({
    backupId,
    version: "1.2.3",
    createdAt: new Date("2026-10-20T03:00:00Z"),
    recipient: key.recipient,
    manifestKey: manifestKeyFrom(key.identity),
    environment: ENVIRONMENT,
    databaseUrl: "postgres://unused",
    directory,
    dumper: fakeDump(new TextEncoder().encode("the dump")),
    dumpTimeoutMs: 1000,
  });
}

async function text(stream: ReadableStream<Uint8Array>) {
  return new Response(stream).text();
}

test("an archive holds the dump and the .env encrypted to the recovery key, and only that key opens it", async () => {
  const directory = await scratch();
  const key = await generateAgeIdentity();
  const built = await archiveFor(key, directory);
  const raw = await readFile(built.path);
  expect(raw.includes(Buffer.from(ENVIRONMENT.MARQUEKEY_KEK))).toBe(false);
  expect(raw.includes(Buffer.from("the dump"))).toBe(false);
  const opened = await openArchive(built.path, key.identity);
  expect(opened.environment).toEqual(ENVIRONMENT);
  expect(await text(await opened.dump())).toBe("the dump");
  expect(opened.manifest.recipient).toBe(key.recipient);
  const other = await generateAgeIdentity();
  await expect(openArchive(built.path, other.identity)).rejects.toThrow("not a backup of this instance");
});

test("the recovery key is hybrid age, and an X25519 identity or recipient neither opens a backup nor is accepted, with wrong_recovery_key", async () => {
  const directory = await scratch();
  const key = await generateAgeIdentity();
  expect(key.identity).toMatch(/^AGE-SECRET-KEY-PQ-1[02-9AC-HJ-NP-Z]{58}$/);
  expect(key.recipient).toMatch(/^age1pq1[02-9ac-hj-np-z]+$/);
  expect(key.recipient).toHaveLength(1959);
  const built = await archiveFor(key, directory, "bkp_hybrid");
  const classic = await generateX25519Identity();
  await expect(openArchive(built.path, classic)).rejects.toThrow("not a backup of this instance");
  await expect(openBackupFile(built.path, `# old key\n${classic}\n`)).rejects.toMatchObject({
    code: "wrong_recovery_key",
  });
  expect((await openBackupFile(built.path, `# key\n${key.identity.toLowerCase()}\n`)).manifest.backupId).toBe(
    "bkp_hybrid",
  );
  const refused = await harness.request(operator, "PUT", "/v1/recovery-key", {
    recipient: await identityToRecipient(classic),
    manifestKey: "a".repeat(64),
  });
  expect([refused.status, refused.json]).toMatchObject([
    422,
    { code: "wrong_recovery_key", nextStep: "Use the post-quantum key (AGE-SECRET-KEY-PQ-1...)" },
  ]);
  const malformed = await harness.request(operator, "PUT", "/v1/recovery-key", {
    recipient: key.recipient.slice(0, -1),
    manifestKey: "a".repeat(64),
  });
  expect([malformed.status, (malformed.json as { code: string }).code]).toEqual([400, "invalid_request"]);
  const insert = async (recipient: string) => {
    await harness.db.insert(instanceRecoveryKeys).values({
      id: fixtureId(random, "rck_"),
      recipient,
      status: "retired",
      manifestKeyEnc: fixtureSealed(random),
    });
  };
  await expect(insert(await identityToRecipient(classic))).rejects.toThrow();
  await expect(insert(key.recipient.slice(0, -1))).rejects.toThrow();
  await insert(key.recipient);
  await harness.db.delete(instanceRecoveryKeys).where(eq(instanceRecoveryKeys.recipient, key.recipient));
});

test("a backup forged with the public recipient, or with a changed file, does not open", async () => {
  const directory = await scratch();
  const key = await generateAgeIdentity();
  const forged = join(directory, "forged");
  await rm(forged, { recursive: true, force: true });
  const { mkdir } = await import("node:fs/promises");
  await mkdir(forged);
  const dump = await encryptBytes(key.recipient, "attacker dump");
  const secrets = await encryptBytes(key.recipient, renderEnvironment(ENVIRONMENT));
  await writeFile(join(forged, "postgres.dump.age"), dump);
  await writeFile(join(forged, "secrets.age"), secrets);
  const { createHash } = await import("node:crypto");
  const entry = (bytes: Uint8Array) => ({
    sizeBytes: bytes.length,
    sha256: createHash("sha256").update(bytes).digest("hex"),
  });
  await writeFile(
    join(forged, "manifest.json"),
    signManifest(createHmac("sha256", "guess").update("x").digest("hex"), {
      formatVersion: 1,
      kind: "marquekey-instance",
      backupId: "bkp_forged",
      version: "1.2.3",
      createdAt: "2026-10-20T03:00:00.000Z",
      recipient: key.recipient,
      files: { "postgres.dump.age": entry(dump), "secrets.age": entry(secrets) },
    }),
  );
  const path = join(directory, "forged.tar");
  await writeTar(
    path,
    ["manifest.json", "postgres.dump.age", "secrets.age"].map((name) => ({ name, path: join(forged, name) })),
    new Date(),
  );
  await expect(openArchive(path, key.identity)).rejects.toThrow("not a backup of this instance");

  const built = await archiveFor(key, directory, "bkp_tampered");
  const bytes = await readFile(built.path);
  const secretsEntry = (await listTar(built.path)).find((entry) => entry.name === "secrets.age");
  const at = (secretsEntry?.offset ?? 0) + (secretsEntry?.sizeBytes ?? 0) - 1;
  bytes[at] = (bytes[at] ?? 0) ^ 1;
  await writeFile(built.path, bytes);
  await expect(openArchive(built.path, key.identity)).rejects.toThrow("not a backup of this instance");
  await writeFile(built.path, bytes.subarray(0, 700));
  await expect(openArchive(built.path, key.identity)).rejects.toThrow("not a backup of this instance");
});

test("without a recovery key the instance does not back up, and the key is set with reauthentication", async () => {
  const deps = await backupDeps();
  await expect(queueBackup(deps, "manual", { type: "system" })).rejects.toMatchObject({
    code: "recovery_key_required",
  });
  const stale = await harness.request(
    { ...operator, authenticatedAt: new Date(harness.clock.now().getTime() - 3_600_000) },
    "PUT",
    "/v1/recovery-key",
    { recipient: (await generateAgeIdentity()).recipient, manifestKey: "a".repeat(64) },
  );
  expect(stale.status).toBe(403);
  const owner: TestPrincipal = { vendorId: fixtureId(random, "ven_"), mode: "test", resellerId: null };
  expect((await harness.request(owner, "GET", "/v1/backups")).status).toBe(403);
});

test("backup and restore on a clean database: the signing key opens with the KEK of secrets.age and the old document still verifies", async () => {
  const fake = await fakeS3();
  const deps = await backupDeps({ port: fake.port });
  const key = await saveRecoveryKey();
  await harness.db
    .insert(instanceSettings)
    .values({ key: "storageDestinations.allowPrivateAddresses", value: true })
    .onConflictDoUpdate({ target: instanceSettings.key, set: { value: true } });
  const created = await harness.request(operator, "POST", "/v1/storage-destinations", {
    name: "lan",
    provider: "s3",
    config: { endpoint: "http://s3.lan.test", region: "us-east-1", bucket: "backups", folder: "instance" },
    secrets: { accessKeyId: "AKIATEST", secretAccessKey: "very-secret-key" },
  });
  expect(created.status).toBe(201);
  expect(created.text).not.toContain("very-secret-key");
  const destinationId = (created.json as { id: string }).id;
  expect((await testDestination(deps, destinationId)).lastTest?.ok).toBe(true);
  expect(
    (await harness.request(operator, "PUT", "/v1/backups/destinations", { destinationIds: [destinationId] })).status,
  ).toBe(200);

  const pair = generateEd25519KeyPair(random);
  await harness.db.transaction((tx) =>
    writeInstanceSecret(tx, deps, "test_signing_key", pair.privateKeyPem, harness.clock.now()),
  );
  const document = Buffer.from("license document");
  const signature = sign(null, document, createPrivateKey(pair.privateKeyPem));

  const queued = await harness.request(operator, "POST", "/v1/backups");
  expect(queued.status).toBe(201);
  const backupId = (queued.json as { id: string }).id;
  expect((await harness.request(operator, "POST", "/v1/backups")).status).toBe(409);
  await runBackupTick(deps);
  const [done] = await harness.db.select().from(instanceBackups).where(eq(instanceBackups.id, backupId));
  expect(done?.status).toBe("ok");
  const [copy] = await harness.db
    .select()
    .from(instanceBackupCopies)
    .where(eq(instanceBackupCopies.instanceBackupId, backupId));
  expect(copy?.status).toBe("ok");
  expect(fake.objects.has(`/backups/instance/marquekey-backup-${backupId}.tar`)).toBe(true);
  expect(fake.unsigned).toBe(0);

  const keyFile = `# recovery key\n${key.identity}\n`;
  const archive = await openBackupFile(archivePath(deps, backupId), keyFile);
  expect(archive.environment.MARQUEKEY_KEK).toBe(harness.config.MARQUEKEY_KEK);
  await harness.db.delete(instanceSecrets);
  await harness.db.delete(instanceKek);
  expect(await readInstanceSecret(harness.db, deps, "test_signing_key")).toBeNull();

  const restoredConfig = loadConfig(archive.environment);
  const { db, close } = createDb(restoredConfig.DATABASE_URL, { max: 2 });
  try {
    const restoredDeps = {
      ...createDeps(restoredConfig, db, { now: harness.clock.now, log: silentLog }),
      backups: deps.backups,
    };
    await restoreDatabase(archive, {
      databaseUrl: restoredConfig.DATABASE_URL,
      kek: restoredConfig.MARQUEKEY_KEK,
      version: restoredConfig.MARQUEKEY_VERSION,
      dumper: jsonDumper,
      timeoutMs: 60_000,
      now: harness.clock.now(),
    });
    await markRestored(restoredDeps, { backupId: archive.manifest.backupId, createdAt: archive.manifest.createdAt });
    await markRestored(restoredDeps, { backupId: archive.manifest.backupId, createdAt: archive.manifest.createdAt });
    const restoredKey = await readInstanceSecret(db, restoredDeps, "test_signing_key");
    expect(restoredKey).toBe(pair.privateKeyPem);
    const publicKey = createPublicKey(pair.publicKeyPem);
    expect(verify(null, document, publicKey, signature)).toBe(true);
    const next = Buffer.from("renewed document");
    expect(verify(null, next, publicKey, sign(null, next, createPrivateKey(restoredKey ?? "")))).toBe(true);
    expect(await isSigningPaused(db)).toBe(true);
  } finally {
    await close();
  }
  const restoredEvents = await harness.db.select().from(events).where(eq(events.action, "instance.restored"));
  expect(new Set(restoredEvents.map((event) => event.vendorId)).size).toBe(restoredEvents.length);
  const pending = await harness.request(operator, "GET", "/v1/restores/pending");
  const restoreId = (pending.json as { restore: { id: string; backupId: string } }).restore.id;
  expect((pending.json as { restore: { backupId: string } }).restore.backupId).toBe(backupId);
  expect((await harness.request(operator, "POST", `/v1/restores/${restoreId}/trust-review`)).status).toBe(200);
  expect(await isSigningPaused(harness.db)).toBe(false);
  expect((await harness.request(operator, "POST", `/v1/restores/${restoreId}/trust-review`)).status).toBe(409);
});

test("a wrong key or a foreign KEK stops the restore before the database changes", async () => {
  const deps = await backupDeps();
  const key = await saveRecoveryKey();
  const queued = await queueBackup(deps, "manual", { type: "system" });
  await executeBackup(deps, queued.id);
  const other = await generateAgeIdentity();
  await expect(openBackupFile(archivePath(deps, queued.id), other.identity)).rejects.toMatchObject({
    code: "backup_invalid",
  });
  await expect(openBackupFile(archivePath(deps, queued.id), "no key here")).rejects.toMatchObject({
    code: "wrong_recovery_key",
  });
  const archive = await openBackupFile(archivePath(deps, queued.id), key.identity);
  const input = {
    databaseUrl: harness.config.DATABASE_URL,
    kek: Buffer.alloc(32, 1).toString("base64"),
    version: harness.config.MARQUEKEY_VERSION,
    dumper: jsonDumper,
    timeoutMs: 60_000,
    now: harness.clock.now(),
  };
  await expect(restoreDatabase(archive, input)).rejects.toMatchObject({ code: "backup_invalid" });
  await expect(
    restoreDatabase(
      { ...archive, manifest: { ...archive.manifest, version: "99.0.0" } },
      { ...input, kek: harness.config.MARQUEKEY_KEK },
    ),
  ).rejects.toMatchObject({ code: "backup_newer_than_server" });
});

test("retention keeps the newest backups and deletes the local file of the others", async () => {
  const deps = await backupDeps();
  await saveRecoveryKey();
  await harness.db
    .insert(instanceSettings)
    .values({ key: "backups.retentionCount", value: 1 })
    .onConflictDoUpdate({ target: instanceSettings.key, set: { value: 1 } });
  const ids: string[] = [];
  for (let index = 0; index < 2; index++) {
    harness.clock.advance(60_000);
    const queued = await queueBackup(deps, "manual", { type: "system" });
    await executeBackup(deps, queued.id);
    ids.push(queued.id);
  }
  await applyRetention(deps);
  const rows = await harness.db.select().from(instanceBackups);
  expect(rows.find((row) => row.id === ids[0])?.status).toBe("expired");
  expect(rows.find((row) => row.id === ids[1])?.status).toBe("ok");
  await expect(readFile(archivePath(deps, ids[0] ?? ""))).rejects.toThrow();
  await harness.db.delete(instanceSettings).where(eq(instanceSettings.key, "backups.retentionCount"));
});

test("a backup marked failed while its dump runs stays failed and is not completed afterwards", async () => {
  const deps = await backupDeps();
  await saveRecoveryKey();
  harness.clock.advance(60_000);
  const queued = await queueBackup(deps, "manual", { type: "system" });
  const interrupting: DatabaseDumper = {
    ...jsonDumper,
    dump: (...args) => {
      const run = jsonDumper.dump(...args);
      const marked = harness.db
        .update(instanceBackups)
        .set({ status: "failed", failureCode: "interrupted" })
        .where(eq(instanceBackups.id, queued.id))
        .then(() => run.done);
      return { stream: run.stream, done: marked };
    },
  };
  const result = await executeBackup({ ...deps, backups: { ...deps.backups, dumper: interrupting } }, queued.id);
  expect(result.status).toBe("failed");
  const [row] = await harness.db.select().from(instanceBackups).where(eq(instanceBackups.id, queued.id));
  expect(row?.status).toBe("failed");
  const completed = await harness.db.select().from(events).where(eq(events.action, "instance_backup.completed"));
  expect(completed.some((event) => JSON.stringify(event.data).includes(queued.id))).toBe(false);
});

test("the schedule queues one backup per run, and a missed run is caught up", async () => {
  const deps = await backupDeps();
  await saveRecoveryKey();
  harness.clock.set(new Date("2026-11-02T03:00:20Z"));
  await runBackupTick(deps);
  await runBackupTick(deps);
  const scheduled = await harness.db.select().from(instanceBackups).where(eq(instanceBackups.trigger, "schedule"));
  expect(scheduled.length).toBe(1);
  harness.clock.set(new Date("2026-11-03T07:00:00Z"));
  await runBackupTick(deps);
  const caughtUp = await harness.db.select().from(instanceBackups).where(eq(instanceBackups.trigger, "catch_up"));
  expect(caughtUp.length).toBe(1);
});

test("in cloud, retention expires by age with the cloud setting and always keeps the newest backup", async () => {
  const deps = await backupDeps();
  await saveRecoveryKey();
  await harness.db.insert(instanceSettings).values({ key: "instance.profile", value: "cloud" });
  await harness.db
    .insert(instanceSettings)
    .values({ key: "cloud.backups.retentionDays", value: 7 })
    .onConflictDoUpdate({ target: instanceSettings.key, set: { value: 7 } });
  const ids: string[] = [];
  const today = harness.clock.now();
  for (const days of [20, 3, 0]) {
    harness.clock.set(new Date(today.getTime() - days * 86_400_000));
    const queued = await queueBackup(deps, "manual", { type: "system" });
    await executeBackup(deps, queued.id);
    ids.push(queued.id);
  }
  await applyRetention(deps);
  const rows = await harness.db.select().from(instanceBackups);
  const statusOf = (id: string | undefined) => rows.find((row) => row.id === id)?.status;
  expect(statusOf(ids[0])).toBe("expired");
  expect(statusOf(ids[1])).toBe("ok");
  expect(statusOf(ids[2])).toBe("ok");
  await harness.db
    .delete(instanceSettings)
    .where(inArray(instanceSettings.key, ["instance.profile", "cloud.backups.retentionDays"]));
});

async function offsiteDestination(fake: FakeS3) {
  await harness.db
    .insert(instanceSettings)
    .values({ key: "storageDestinations.allowPrivateAddresses", value: true })
    .onConflictDoUpdate({ target: instanceSettings.key, set: { value: true } });
  const created = await harness.request(operator, "POST", "/v1/storage-destinations", {
    name: `offsite-${fake.port}`,
    provider: "s3",
    config: { endpoint: "http://s3.lan.test", region: "us-east-1", bucket: "backups" },
    secrets: { accessKeyId: "AKIATEST", secretAccessKey: "very-secret-key" },
  });
  expect(created.status).toBe(201);
  return (created.json as { id: string }).id;
}

async function backupWithCopy(
  deps: Deps,
  destinationId: string,
  copy: Partial<typeof instanceBackupCopies.$inferInsert>,
) {
  harness.clock.advance(60_000);
  const queued = await queueBackup(deps, "manual", { type: "system" });
  await executeBackup(deps, queued.id);
  await harness.db.insert(instanceBackupCopies).values({
    instanceBackupId: queued.id,
    storageDestinationId: destinationId,
    prefix: `marquekey-backup-${queued.id}.tar`,
    status: "running",
    attempts: 1,
    ...copy,
  });
  return queued.id;
}

async function copyOf(backupId: string) {
  const [copy] = await harness.db
    .select()
    .from(instanceBackupCopies)
    .where(eq(instanceBackupCopies.instanceBackupId, backupId));
  return copy;
}

test("a copy left running by a stopped process goes back to pending and is delivered, or fails after its last attempt", async () => {
  const fake = await fakeS3();
  const deps = await backupDeps({ port: fake.port });
  await saveRecoveryKey();
  const destinationId = await offsiteDestination(fake);
  const stopped = await backupWithCopy(deps, destinationId, { heartbeatAt: harness.clock.now() });
  const exhausted = await backupWithCopy(deps, destinationId, { heartbeatAt: null, attempts: 5 });
  const alive = await backupWithCopy(deps, destinationId, { heartbeatAt: harness.clock.now() });
  harness.clock.advance(10 * 60_000);
  await harness.db
    .update(instanceBackupCopies)
    .set({ heartbeatAt: harness.clock.now() })
    .where(eq(instanceBackupCopies.instanceBackupId, alive));
  harness.clock.advance(6 * 60_000);
  await runBackupTick(deps);
  expect(await copyOf(stopped)).toMatchObject({ status: "ok", attempts: 2 });
  expect(fake.objects.has(`/backups/marquekey-backup-${stopped}.tar`)).toBe(true);
  expect(await copyOf(exhausted)).toMatchObject({ status: "failed", failureCode: "copy_interrupted" });
  expect(await copyOf(alive)).toMatchObject({ status: "running", attempts: 1 });
  await harness.db.delete(instanceBackupCopies);
  await harness.db.delete(instanceBackups);
});

test("retention removes the object and aborts the uploads of a failed or stale copy, and waits for a live one", async () => {
  const fake = await fakeS3();
  const deps = await backupDeps({ port: fake.port });
  await saveRecoveryKey();
  const destinationId = await offsiteDestination(fake);
  const failed = await backupWithCopy(deps, destinationId, { status: "failed", attempts: 5 });
  const stale = await backupWithCopy(deps, destinationId, { heartbeatAt: null });
  const live = await backupWithCopy(deps, destinationId, { heartbeatAt: harness.clock.now() });
  const never = await backupWithCopy(deps, destinationId, { status: "pending", attempts: 0 });
  for (const id of [failed, stale, live]) {
    fake.objects.set(`/backups/marquekey-backup-${id}.tar`, Buffer.from("part"));
    fake.uploads.set(`upload-${id}`, `marquekey-backup-${id}.tar`);
  }
  harness.clock.advance(60_000);
  await executeBackup(deps, (await queueBackup(deps, "manual", { type: "system" })).id);
  await harness.db
    .insert(instanceSettings)
    .values({ key: "backups.retentionCount", value: 1 })
    .onConflictDoUpdate({ target: instanceSettings.key, set: { value: 1 } });
  await applyRetention(deps);
  const backups = await harness.db.select().from(instanceBackups);
  const statusOf = (id: string) => backups.find((row) => row.id === id)?.status;
  for (const id of [failed, stale, never]) {
    expect([id, (await copyOf(id))?.status, statusOf(id)]).toEqual([id, "deleted", "expired"]);
  }
  for (const id of [failed, stale]) {
    expect(fake.objects.has(`/backups/marquekey-backup-${id}.tar`)).toBe(false);
    expect(fake.aborted).toContain(`upload-${id}`);
  }
  expect([(await copyOf(live))?.status, statusOf(live)]).toEqual(["running", "ok"]);
  expect(fake.objects.has(`/backups/marquekey-backup-${live}.tar`)).toBe(true);
  expect(fake.aborted).not.toContain(`upload-${live}`);
  await harness.db.delete(instanceSettings).where(eq(instanceSettings.key, "backups.retentionCount"));
  await harness.db.delete(instanceBackupCopies);
  await harness.db.delete(instanceBackups);
});

test("a destination whose copies retention already deleted can be deleted, and the list says which destinations are in use", async () => {
  const fake = await fakeS3();
  const deps = await backupDeps({ port: fake.port });
  await saveRecoveryKey();
  const kept = await offsiteDestination(fake);
  const old = await backupWithCopy(deps, kept, { status: "ok" });
  const inUse = async () => {
    const listed = await harness.request(operator, "GET", "/v1/storage-destinations");
    const data = (listed.json as { data: { id: string; isInUse: boolean }[] }).data;
    return data.find((item) => item.id === kept)?.isInUse;
  };
  expect(await inUse()).toBe(true);
  const refused = await harness.request(operator, "DELETE", `/v1/storage-destinations/${kept}`);
  expect([refused.status, (refused.json as { code: string }).code]).toEqual([409, "storage_destination_in_use"]);
  await harness.db
    .update(instanceBackupCopies)
    .set({ status: "deleted" })
    .where(eq(instanceBackupCopies.instanceBackupId, old));
  expect(await inUse()).toBe(false);
  expect((await harness.request(operator, "DELETE", `/v1/storage-destinations/${kept}`)).status).toBe(200);
  expect(await copyOf(old)).toBeUndefined();
  await harness.db.delete(instanceBackups);
});
