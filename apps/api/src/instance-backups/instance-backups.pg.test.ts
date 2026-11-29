import { afterAll, expect, test } from "bun:test";
import { createPrivateKey, createPublicKey, sign, verify } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { instanceKek, instanceSecrets } from "@marquekey/db/instance";
import { fixtureId, generateEd25519KeyPair, seededRandom } from "@marquekey/db/testing/fixtures";
import { type PgLauncher, pgDumper } from "../infra/database-dump.ts";
import { type TestPrincipal, useHarness } from "../infra/testing.ts";
import { readInstanceSecret, writeInstanceSecret } from "../instance-secrets/instance-secrets.service.ts";
import { generateAgeIdentity } from "./instance-backups.age.ts";
import { manifestKeyFrom } from "./instance-backups.manifest.ts";
import {
  isSigningPaused,
  markRestored,
  openBackupFile,
  reportRestorePause,
  restoreDatabase,
} from "./instance-backups.restore.ts";
import { archivePath, executeBackup, queueBackup } from "./instance-backups.run.ts";

const POSTGRES_TOOLS_IMAGE = "postgres:18-alpine";
const harness = useHarness("instance_backups_pg");
const random = seededRandom("instance-backups-pg");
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

test("the pause commits with the restore, before any marking, and pg_dump in custom format through a pipe and pg_restore with --clean --single-transaction bring back a key that still signs", async () => {
  const directory = await mkdtemp(join(tmpdir(), "marquekey-pg-backups-"));
  directories.push(directory);
  const dumper = pgDumper(containerTools);
  const deps = { ...harness.deps, backups: { directory, dumper } };
  const key = await generateAgeIdentity();
  const saved = await harness.request(operator, "PUT", "/v1/recovery-key", {
    recipient: key.recipient,
    manifestKey: manifestKeyFrom(key.identity),
  });
  expect(saved.status).toBe(200);
  const pair = generateEd25519KeyPair(random);
  await harness.db.transaction((tx) =>
    writeInstanceSecret(tx, deps, "test_signing_key", pair.privateKeyPem, harness.clock.now()),
  );
  const document = Buffer.from("license document");
  const signature = sign(null, document, createPrivateKey(pair.privateKeyPem));

  const queued = await queueBackup(deps, "manual", { type: "system" });
  await executeBackup(deps, queued.id);
  await harness.db.delete(instanceSecrets);
  await harness.db.delete(instanceKek);

  const archive = await openBackupFile(archivePath(deps, queued.id), key.identity);
  await restoreDatabase(archive, {
    databaseUrl: harness.config.DATABASE_URL,
    kek: harness.config.MARQUEKEY_KEK,
    version: harness.config.MARQUEKEY_VERSION,
    dumper,
    timeoutMs: 120_000,
    now: harness.clock.now(),
  });
  expect(await isSigningPaused(harness.db)).toBe(true);
  const logged: string[] = [];
  expect(await reportRestorePause({ db: harness.db, log: (event) => logged.push(event) })).toBe(true);
  expect(logged).toEqual(["restore.signing_paused"]);
  await markRestored(deps, { backupId: archive.manifest.backupId, createdAt: archive.manifest.createdAt });
  const restored = await readInstanceSecret(harness.db, deps, "test_signing_key");
  expect(restored).toBe(pair.privateKeyPem);
  expect(verify(null, document, createPublicKey(pair.publicKeyPem), signature)).toBe(true);
  const next = Buffer.from("renewed document");
  expect(
    verify(null, next, createPublicKey(pair.publicKeyPem), sign(null, next, createPrivateKey(restored ?? ""))),
  ).toBe(true);
  expect(await isSigningPaused(harness.db)).toBe(true);
});
