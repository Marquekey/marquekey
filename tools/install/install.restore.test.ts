import { afterAll, expect, test } from "bun:test";
import { REMOVE_HOSTS_TIMEOUT_MS, release, removeHosts, startHost } from "./install.test-host.ts";

afterAll(removeHosts, REMOVE_HOSTS_TIMEOUT_MS);

const KEY = "AGE-SECRET-KEY-PQ-1QYQSZQGPQYQSZQGPQYQSZQGPQYQSZQGPQYQSZQGPQYQSZQGPQYQS0EXAMPL";
const BACKUP_ENV = [
  "DATABASE_URL=postgres://marquekey:restored-password@postgres:5432/marquekey",
  "POSTGRES_PASSWORD=restored-password",
  `MARQUEKEY_KEK=${Buffer.alloc(32, 9).toString("base64")}`,
  "MARQUEKEY_SESSION_SECRET=restored-session-secret-restored-session",
  "MARQUEKEY_STORE_SECRET=restored-store-secret-restored-store-sec",
  "MARQUEKEY_PUBLIC_URL=https://licenses.example.test",
  "MARQUEKEY_TLS_ASK_SECRET=restored-tls-secret-restored-tls-secret0",
  "",
].join("\n");

async function cleanHost() {
  const host = await startHost();
  await host.write("/state/recovery-key", KEY);
  await host.write("/state/backup-env", BACKUP_ENV);
  await host.write("/root/marquekey-backup-bkp_1.tar", "an encrypted backup");
  await host.write("/root/recovery-key.txt", KEY);
  await host.write("/install.sh", await release());
  return host;
}

test("restore on a clean host writes the .env from secrets.age and restores the database with only the backup and the key", async () => {
  const host = await cleanHost();
  const result = await host.exec(
    "sh /install.sh restore /root/marquekey-backup-bkp_1.tar --recovery-key /root/recovery-key.txt --yes",
  );
  expect(result.code).toBe(0);
  expect(await host.exists("/opt/marquekey/update/admin-errors.log")).toBe(false);
  const restored = await host.read("/opt/marquekey/.env");
  const owner = "postgres://marquekey:restored-password@postgres:5432/marquekey";
  expect(restored.split("\n").filter((line) => !line.startsWith("DATABASE_"))).toEqual(
    BACKUP_ENV.split("\n").filter((line) => !line.startsWith("DATABASE_")),
  );
  expect(restored).toContain(`\nDATABASE_MIGRATION_URL=${owner}\n`);
  expect(restored).toMatch(/^DATABASE_URL=postgres:\/\/marquekey_app:[0-9a-f]{64}@postgres:5432\/marquekey$/m);
  expect((await host.read("/state/restore-database-url")).trim()).toBe(owner);
  expect(await host.mode("/opt/marquekey/.env")).toBe("600");
  expect(await host.exists("/state/database-restored")).toBe(true);
  expect(await host.read("/opt/marquekey/Caddyfile")).toContain(
    'header_up marquekey-internal "restored-tls-secret-restored-tls-secret0"',
  );
  expect((await host.read("/state/tls-secret")).trim()).toBe("restored-tls-secret-restored-tls-secret0");
  expect(await host.read("/state/installer-settings")).not.toContain("trustedProxyHops");
  expect(await host.exists("/opt/marquekey/restore")).toBe(false);
  expect(await host.exists("/opt/marquekey/restore.pending")).toBe(false);
  expect(await host.exists("/state/started-unmarked")).toBe(false);
  const leaked = await host.exec(`grep -rlF ${KEY} /opt/marquekey /state/calls || true`);
  expect(leaked.stdout.trim()).toBe("");
  expect(result.stdout).toContain("Signing is paused until an operator confirms the review of the chain of trust");
  const calls = await host.read("/state/calls");
  expect(calls).toContain("--network none");
  expect(calls).toMatch(
    /verify --certificate-identity-regexp .* ghcr\.io\/marquekey\/server@sha256:a{64}\n(.|\n)*open-secrets/,
  );
});

test("a wrong recovery key leaves the host without a .env", async () => {
  const host = await cleanHost();
  await host.write("/root/recovery-key.txt", KEY.replace("EXAMPL", "OTHERS"));
  const result = await host.exec(
    "sh /install.sh restore /root/marquekey-backup-bkp_1.tar --recovery-key /root/recovery-key.txt --yes",
  );
  expect(result.code).not.toBe(0);
  expect(result.stderr).toContain("the backup did not open with this recovery key");
  expect(await host.exists("/opt/marquekey/.env")).toBe(false);
  expect(await host.exists("/opt/marquekey/restore")).toBe(false);
});

test("a classic age key is refused with the line to paste before anything changes", async () => {
  const host = await cleanHost();
  await host.write(
    "/root/recovery-key.txt",
    "# created: 2026-01-01\nAGE-SECRET-KEY-1QYQSZQGPQYQSZQGPQYQSZQGPQYQSZQGPQYQSZQGPQYQSZQGPQYQS0EXAMPL\n",
  );
  const result = await host.exec(
    "sh /install.sh restore /root/marquekey-backup-bkp_1.tar --recovery-key /root/recovery-key.txt --yes",
  );
  expect(result.code).not.toBe(0);
  expect(result.stderr).toContain(
    "that is not a recovery key; the key is the line that starts with AGE-SECRET-KEY-PQ-1",
  );
  expect(await host.exists("/opt/marquekey")).toBe(false);
});

test("restore refuses a host with an instance unless --replace, and keeps the old .env aside", async () => {
  const host = await cleanHost();
  expect((await host.exec("sh /install.sh --yes")).code).toBe(0);
  const refused = await host.admin(
    "restore /root/marquekey-backup-bkp_1.tar --recovery-key /root/recovery-key.txt --yes",
  );
  expect(refused.code).not.toBe(0);
  expect(refused.stderr).toContain("pass --replace");
  const old = await host.read("/opt/marquekey/.env");
  const replaced = await host.admin(
    "restore /root/marquekey-backup-bkp_1.tar --recovery-key /root/recovery-key.txt --yes --replace",
  );
  expect(replaced.code).toBe(0);
  expect((await host.read("/state/volume-password")).trim()).toBe("restored-password");
  expect(await host.read("/state/calls")).not.toContain("restored-password");
  expect(await host.exists("/opt/marquekey/.env.before-restore")).toBe(false);
  expect(old).not.toBe(await host.read("/opt/marquekey/.env"));
  expect((await host.env()).MARQUEKEY_KEK).toBe(Buffer.alloc(32, 9).toString("base64"));
});

const RESTORE = "restore /root/marquekey-backup-bkp_1.tar --recovery-key /root/recovery-key.txt --yes";

test("a restore cut before the pause is recorded never starts the server, and the next start records the pause first", async () => {
  const host = await cleanHost();
  await host.exec("touch /state/fail-restore-db");
  const cut = await host.exec(`sh /install.sh ${RESTORE}`);
  expect(cut.code).not.toBe(0);
  expect(cut.stderr).toContain("the server stays stopped");
  expect(await host.exists("/state/running/server")).toBe(false);
  expect(await host.read("/opt/marquekey/restore.pending")).toContain("BACKUP_ID=bkp_01RESTORED000000000000000");
  await host.exec("rm /state/fail-restore-db; touch /state/database-restored");
  const started = await host.exec("sh /install.sh --yes");
  expect(started.code).toBe(0);
  expect(await host.exists("/state/started-unmarked")).toBe(false);
  expect((await host.read("/state/admin-calls")).split("\n")).toContain(
    "run backup mark-restored bkp_01RESTORED000000000000000 2026-10-20T03:00:00.000Z",
  );
  expect(await host.exists("/opt/marquekey/restore.pending")).toBe(false);
});

test("when recording the pause fails the server stays down, and running the restore again resumes it", async () => {
  const host = await cleanHost();
  await host.exec("touch /state/fail-restore-db");
  expect((await host.exec(`sh /install.sh ${RESTORE}`)).code).not.toBe(0);
  await host.exec("rm /state/fail-restore-db; touch /state/fail-mark /state/database-restored");
  const blocked = await host.exec("sh /install.sh --yes");
  expect(blocked.code).not.toBe(0);
  expect(blocked.stderr).toContain("the server stays stopped");
  expect(await host.exists("/state/running/server")).toBe(false);
  await host.exec("rm /state/fail-mark /state/database-restored");
  const resumed = await host.exec(`sh /install.sh ${RESTORE}`);
  expect(resumed.code).toBe(0);
  expect(await host.exists("/state/started-unmarked")).toBe(false);
  expect(await host.exists("/opt/marquekey/restore.pending")).toBe(false);
});

test("a restore that cannot stop the running instance aborts before touching anything", async () => {
  const host = await cleanHost();
  expect((await host.exec("sh /install.sh --yes")).code).toBe(0);
  const env = await host.read("/opt/marquekey/.env");
  await host.exec("touch /state/fail-down");
  const result = await host.admin(`${RESTORE} --replace`);
  expect(result.code).not.toBe(0);
  expect(result.stderr).toContain("could not stop the running instance; nothing was restored");
  expect(await host.read("/opt/marquekey/.env")).toBe(env);
  expect(await host.exists("/state/database-restored")).toBe(false);
  expect(await host.exists("/opt/marquekey/.lock")).toBe(false);
});

const NEW_PRIMARY =
  "postgres://marquekey:restored-password@db-b.internal:5432/marquekey?target_session_attrs=read-write";

test("restore with --database-url restores into a new primary and keeps every other secret of the backup", async () => {
  const host = await cleanHost();
  const refused = await host.exec(`sh /install.sh ${RESTORE} --database-url 'mysql://db-b.internal/marquekey'`);
  expect(refused.code).not.toBe(0);
  expect(refused.stderr).toContain("--database-url must be a postgres:// URL");
  expect(await host.exists("/opt/marquekey/.env")).toBe(false);
  const result = await host.exec(`sh /install.sh ${RESTORE} --database-url '${NEW_PRIMARY}'`);
  expect(result.code).toBe(0);
  expect((await host.read("/state/restore-database-url")).trim()).toBe(NEW_PRIMARY);
  const env = await host.env();
  expect(env.DATABASE_URL).toBe(NEW_PRIMARY);
  expect(env.MARQUEKEY_KEK).toBe(Buffer.alloc(32, 9).toString("base64"));
  expect(env.MARQUEKEY_SESSION_SECRET).toBe("restored-session-secret-restored-session");
  expect(await host.mode("/opt/marquekey/.env")).toBe("600");
  expect(await host.read("/opt/marquekey/compose.yml")).not.toContain("postgres");
  expect(await host.read("/state/calls")).not.toMatch(/ up -d postgres/);
});

test("a restore cut after the .env is written resumes against the new primary when run again with --database-url", async () => {
  const host = await cleanHost();
  await host.exec("touch /state/fail-restore-db");
  expect((await host.exec(`sh /install.sh ${RESTORE} --database-url '${NEW_PRIMARY}'`)).code).not.toBe(0);
  expect((await host.env()).DATABASE_URL).toBe(NEW_PRIMARY);
  await host.exec("rm /state/fail-restore-db");
  expect((await host.exec(`sh /install.sh ${RESTORE} --database-url '${NEW_PRIMARY}'`)).code).toBe(0);
  expect((await host.read("/state/restore-database-url")).trim()).toBe(NEW_PRIMARY);
});

test("--database-url is refused outside restore", async () => {
  const host = await cleanHost();
  const result = await host.exec(`sh /install.sh --yes --database-url '${NEW_PRIMARY}'`);
  expect(result.code).not.toBe(0);
  expect(result.stderr).toContain("--database-url only applies to restore");
  expect(await host.exists("/opt/marquekey/.env")).toBe(false);
});

test("a backup with a runtime login apart keeps both URLs, and --database-url leaves only the URL it gives", async () => {
  const owner = "postgres://marquekey:restored-password@postgres:5432/marquekey";
  const runtime = `postgres://marquekey_app:${"f".repeat(64)}@postgres:5432/marquekey`;
  const split = BACKUP_ENV.replace(
    `DATABASE_URL=${owner}\n`,
    `DATABASE_URL=${runtime}\nDATABASE_MIGRATION_URL=${owner}\n`,
  );
  const host = await cleanHost();
  await host.write("/state/backup-env", split);
  expect((await host.exec(`sh /install.sh ${RESTORE}`)).code).toBe(0);
  expect(await host.read("/opt/marquekey/.env")).toBe(split);
  expect((await host.read("/state/restore-database-url")).trim()).toBe(owner);
  const other = await cleanHost();
  await other.write("/state/backup-env", split);
  expect((await other.exec(`sh /install.sh ${RESTORE} --database-url '${NEW_PRIMARY}'`)).code).toBe(0);
  const env = await other.env();
  expect(env.DATABASE_URL).toBe(NEW_PRIMARY);
  expect(env.DATABASE_MIGRATION_URL).toBeUndefined();
});
