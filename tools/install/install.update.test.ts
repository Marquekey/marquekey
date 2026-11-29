import { afterAll, expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { signerIdentity } from "@marquekey/contracts/release-manifest";
import { renderInstaller } from "@marquekey/installer";
import { pinnedImages } from "./install.render.ts";
import {
  digest,
  INSTALLER_URL,
  REMOVE_HOSTS_TIMEOUT_MS,
  REPOSITORY,
  release,
  removeHosts,
  startHost,
  UPDATES_URL,
} from "./install.test-host.ts";

afterAll(removeHosts, REMOVE_HOSTS_TIMEOUT_MS);

type Host = Awaited<ReturnType<typeof startHost>>;

const ORIGIN = UPDATES_URL.replace("https://", "/state/www/");
const ID = "iupd_01KAAAAAAAAAAAAAAAAAAAAAAA";
const OTHER_ID = "iupd_01KBBBBBBBBBBBBBBBBBBBBBBB";
const STATUS = "/opt/marquekey/update/status/status.json";
const TIMEOUT = 120_000;

async function installed(args = "--yes --domain licenses.example.test --host store.example.test") {
  const host = await startHost();
  const result = await host.install(release(), args);
  expect(result.code).toBe(0);
  return host;
}

async function publish(
  host: Host,
  version: string,
  char: string,
  options: { tag?: string; script?: string; minimumVersion?: string } = {},
) {
  const script = options.script ?? (await release(version, digest(char), options.minimumVersion));
  await host.write(`${ORIGIN}/${version}/install.sh`, script);
  await host.write(
    `${ORIGIN}/${version}/install.sh.sigstore.json`,
    `signed by ${signerIdentity(REPOSITORY, options.tag ?? `v${version}`)}`,
  );
  return script;
}

async function status(host: Host, path = STATUS) {
  return JSON.parse(await host.read(path)) as Record<string, unknown>;
}

async function finished(host: Host) {
  return (await host.read("/state/finished"))
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

const runningDigest = async (host: Host) => (await host.read("/opt/marquekey/compose.yml")).match(/server@(\S+)/)?.[1];

async function request(host: Host, id: string, lines: string[], name = `${id}.req`) {
  const path = `/opt/marquekey/update/requests/${name}`;
  await host.write(path, `${lines.join("\n")}\n`);
  await host.exec(`chown 10001:10001 '${path}'`);
  return path;
}

const validRequest = (id = ID, version = "0.2.0") => [
  "schema=1",
  `update_id=${id}`,
  `version=${version}`,
  "start_timeout_seconds=300",
];

test(
  "update --version verifies the installer of that tag, dumps the database, keeps the files and moves to the new digest",
  async () => {
    const host = await installed();
    const env = await host.env();
    expect((await host.admin("update config UPDATE_KEEP_DUMPS=5 UPDATE_LOCK_WAIT_SECONDS=120")).code).toBe(0);
    await publish(host, "0.2.0", "b");
    const result = await host.admin("update --version 0.2.0");
    expect(result.code).toBe(0);
    expect(await runningDigest(host)).toBe(digest("b"));
    expect(await host.exists("/opt/marquekey/update/admin-errors.log")).toBe(false);
    expect(await host.env()).toEqual(env);
    const calls = await host.read("/state/calls");
    expect(calls).toContain(
      `--certificate-identity ${signerIdentity(REPOSITORY, "v0.2.0")} --certificate-oidc-issuer https://token.actions.githubusercontent.com /cosign/blob/install.sh`,
    );
    expect(await status(host)).toMatchObject({
      source: "console",
      status: "succeeded",
      step: "started",
      fromVersion: "0.1.0",
      toVersion: "0.2.0",
      updateId: null,
    });
    expect((await finished(host)).at(-1)).toMatchObject({ status: "succeeded", toVersion: "0.2.0" });
    const dumps = (await host.exec("ls /opt/marquekey/update/dumps")).stdout.split("\n").filter(Boolean);
    const base = dumps.find((name) => name.endsWith(".dump"))?.replace(/\.dump$/, "") ?? "";
    expect(base).toMatch(/^0\.1\.0-iupd_[0-9A-Z]{26}$/);
    expect(await host.read(`/opt/marquekey/update/dumps/${base}.dump`)).toContain("row-before-update");
    expect(await host.mode(`/opt/marquekey/update/dumps/${base}.dump`)).toBe("600");
    expect((await host.exec(`ls -A /opt/marquekey/update/dumps/${base}.files`)).stdout.split("\n").sort()).toEqual(
      ["", ".env", "Caddyfile", "compose.yml", "installer.env"].sort(),
    );
    const options = await host.read("/opt/marquekey/installer.env");
    expect(options).not.toContain("UPDATES_URL");
    expect(options).not.toContain("RELEASE_REPOSITORY");
    expect(options).toContain("UPDATE_KEEP_DUMPS=5\n");
    expect(options).toContain("UPDATE_LOCK_WAIT_SECONDS=120\n");
    const hostJson = await status(host, "/opt/marquekey/update/status/host.json");
    expect(hostJson).toMatchObject({
      schema: 1,
      unit: "marquekey-update",
      version: "0.2.0",
      database: "own",
      ha: false,
    });
    expect(await host.mode("/opt/marquekey/update/status/host.json")).toBe("644");
    expect(await host.mode(STATUS)).toBe("644");
    expect(await host.read("/opt/marquekey/marquekey.sh")).toContain("VERSION='0.2.0'");
    const secrets = Object.values(env).filter((value) => value.length >= 8);
    const visible = `${await host.read(STATUS)}${calls}${await host.read("/state/finished")}`;
    expect(secrets.filter((secret) => visible.includes(secret))).toEqual([]);
  },
  TIMEOUT,
);

test(
  "cosign runs as its own user on a private copy of what it reads, keeps the registry login and says why it refused",
  async () => {
    const host = await startHost();
    const denied = await host.exec(
      "umask 077 && mkdir /blob && echo x >/blob/install.sh && docker run --rm --user 65532:65532 -v /blob:/blob:ro cosign verify-blob /blob/install.sh",
    );
    expect(denied.code).not.toBe(0);
    expect(denied.stderr).toContain("permission denied");
    const cosignImage = (await pinnedImages()).cosign;
    await host.exec("chown -R 10001:10001 /blob");
    const asImageUser = await host.exec(
      `docker run --rm -v /blob:/blob:ro ${cosignImage} verify-blob /blob/install.sh`,
    );
    expect(asImageUser.stderr).toContain("permission denied");
    const asServer = await host.exec("docker run --rm -v /blob:/blob:ro ghcr.io/marquekey/server@sha256:x true");
    expect(asServer.code).toBe(0);
    await host.exec(": >/state/calls");
    await host.write("/token", "top-secret-token");
    expect((await host.install(release(), "--yes --no-caddy --registry-token-file /token")).code).toBe(0);
    await publish(host, "0.2.0", "b");
    await publish(host, "0.3.0", "c", { tag: "v0.9.0" });
    expect((await host.admin("update --version 0.2.0")).code).toBe(0);
    const calls = (await host.read("/state/calls")).split("\n").filter((line) => line.includes(" verify"));
    expect(calls.length).toBeGreaterThan(2);
    for (const line of calls) {
      expect(line).toContain("--user 65532:65532 -e DOCKER_CONFIG=/cosign/docker -v /tmp/");
      expect(line).toContain("/cosign:ro ");
    }
    const refused = await host.admin("update --version 0.3.0");
    expect(refused.code).not.toBe(0);
    expect(refused.stderr).toMatch(/^cosign: /m);
    expect(await status(host)).toMatchObject({ failureCode: "installer_unsigned" });
    expect(String((await status(host)).failureMessage)).not.toContain("cosign");
    expect((await host.exec("ls -A /tmp")).stdout.trim()).toBe("");
  },
  TIMEOUT,
);

test("the compose file mounts the requests read-write, the status read-only and never the claimed requests or the dumps", async () => {
  const host = await installed();
  const compose = await host.read("/opt/marquekey/compose.yml");
  expect(compose).toContain("- ./update/requests:/var/lib/marquekey/update/requests\n");
  expect(compose).toContain("- ./update/status:/var/lib/marquekey/update/status:ro\n");
  expect(compose).not.toContain("update/claimed");
  expect(compose).not.toContain("update/dumps");
  expect(compose).not.toContain("UPDATES_URL");
  expect(compose).not.toContain("RELEASE_REPOSITORY");
  expect(compose).not.toContain("environment:\n      MARQUEKEY_");
  expect(await host.mode("/opt/marquekey/update/requests")).toBe("700");
  expect((await host.exec("stat -c '%u' /opt/marquekey/update/requests")).stdout.trim()).toBe("10001");
  expect(await host.mode("/opt/marquekey/update/status")).toBe("755");
  expect(await host.mode("/opt/marquekey/update/dumps")).toBe("700");
  for (const unit of [
    "marquekey-update.path",
    "marquekey-update.service",
    "marquekey-update-resume.service",
    "marquekey-update-heartbeat.timer",
    "marquekey-update-heartbeat.service",
  ]) {
    expect(await host.read(`/etc/systemd/system/${unit}`)).toBe(
      await readFile(new URL(`./units/${unit}`, import.meta.url), "utf8"),
    );
  }
  expect(await host.read("/state/systemctl")).toContain(
    "systemctl enable --now marquekey-update.path marquekey-update-heartbeat.timer",
  );
});

test("update without --version refuses, and a version not published, signed by another tag, of another Postgres or below the minimum fails without touching anything", async () => {
  const host = await installed();
  const without = await host.admin("update");
  expect(without.code).not.toBe(0);
  expect(without.stderr).toContain("Pass --version X.Y.Z; the dashboard shows the available version");
  const cases: [string, () => Promise<unknown>, string][] = [
    ["0.2.0", async () => undefined, "version_unavailable"],
    ["0.2.0", () => publish(host, "0.2.0", "b", { tag: "v0.1.9" }), "installer_unsigned"],
    [
      "0.3.0",
      async () =>
        publish(host, "0.3.0", "c", {
          script: (await release("0.3.0", digest("c"))).replace(/^POSTGRES_MAJOR='\d+'$/m, "POSTGRES_MAJOR='99'"),
        }),
      "postgres_major_changed",
    ],
    ["0.4.0", () => publish(host, "0.4.0", "d", { minimumVersion: "0.2.0" }), "below_minimum_version"],
  ];
  for (const [version, prepare, code] of cases) {
    await prepare();
    const result = await host.admin(`update --version ${version}`);
    expect(result.code).not.toBe(0);
    expect(await status(host)).toMatchObject({ status: "failed", failureCode: code });
    expect(await runningDigest(host)).toBe(digest("a"));
    expect((await host.exec("ls /opt/marquekey/update/dumps | wc -l")).stdout.trim()).toBe("0");
  }
  expect((await status(host)).failureMessage).toContain("sudo marquekey-admin update --version 0.2.0");
});

test("a failed backup now leaves offsite_backup_failed and goes on; a failed pg_dump stops with the previous version up", async () => {
  const host = await installed();
  await publish(host, "0.2.0", "b");
  await host.exec("touch /state/no-recovery-key");
  expect((await host.admin("update --version 0.2.0")).code).toBe(0);
  expect(await status(host)).toMatchObject({ status: "succeeded", warnings: ["offsite_backup_failed"] });
  await publish(host, "0.3.0", "c");
  await host.exec("touch /state/fail-pg-dump");
  const failed = await host.admin("update --version 0.3.0");
  expect(failed.code).not.toBe(0);
  expect(await status(host)).toMatchObject({ status: "failed", failureCode: "backup_failed" });
  expect((await status(host)).failureMessage).toContain("Nothing changed");
  expect(await runningDigest(host)).toBe(digest("b"));
  expect(await host.exists("/state/running/server")).toBe(true);
});

test(
  "a broken migration rolls back the database and the files with no process of the old version writing first, and the reason is redacted",
  async () => {
    const host = await installed();
    const env = await host.env();
    await publish(host, "0.2.0", "c");
    await host.write("/state/broken-migration", digest("c"));
    const result = await host.admin("update --version 0.2.0");
    expect(result.code).not.toBe(0);
    expect(result.stderr).toContain("went back to 0.1.0 with its data");
    const current = await status(host);
    expect(current).toMatchObject({ status: "rolled_back", step: "rolling_back", failureCode: "migration_failed" });
    expect(String(current.failureMessage)).toStartWith(
      "A migration of the database failed: relation licenses already exists",
    );
    expect(String(current.failureMessage)).not.toContain("MailSendError");
    expect(result.stderr).toContain("error: migrations failed:");
    expect(await host.exists("/opt/marquekey/update/admin-errors.log")).toBe(false);
    expect(await host.read(STATUS)).not.toContain(env.POSTGRES_PASSWORD ?? "unset");
    expect(await host.read("/state/db")).toBe("row-before-update\n");
    expect(await host.exists("/state/restored-while-running")).toBe(false);
    expect(await runningDigest(host)).toBe(digest("a"));
    expect(await host.exists("/state/running/server")).toBe(true);
    expect(await host.read("/opt/marquekey/marquekey.sh")).toContain("VERSION='0.1.0'");
    expect((await finished(host)).at(-1)).toMatchObject({ status: "rolled_back" });
  },
  TIMEOUT,
);

test(
  "a failed start takes the migration failure from the server log over other error lines, or says the version did not start",
  async () => {
    const host = await installed();
    const mail = '{"level":"error","event":"emails.send_failed","errorClass":"MailSendError"}';
    await publish(host, "0.2.0", "c");
    await host.write("/state/fail-image", digest("c"));
    await host.write(
      "/state/server-log",
      [
        "server-1  | error: migrations failed: division by zero",
        "server-1  |       at ErrorResponse (/app/node_modules/postgres/src/connection.js:819:30)",
        `server-1  | ${mail}`,
        "",
      ].join("\n"),
    );
    expect((await host.admin("update --version 0.2.0")).code).not.toBe(0);
    expect(await status(host)).toMatchObject({
      status: "rolled_back",
      failureCode: "migration_failed",
      failureMessage: "A migration of the database failed: division by zero",
    });
    await host.write("/state/server-log", `server-1  | ${mail}\n`);
    expect((await host.admin("update --version 0.2.0")).code).not.toBe(0);
    expect(await status(host)).toMatchObject({
      status: "rolled_back",
      failureMessage: "The new version did not start",
    });
    expect(await host.exists("/opt/marquekey/update/admin-errors.log")).toBe(false);
  },
  TIMEOUT,
);

test("a failure after /readyz ends succeeded with post_steps_failed and never rolls back", async () => {
  const host = await installed();
  await publish(host, "0.2.0", "b");
  await host.exec("touch /state/fail-daemon-reload");
  expect((await host.admin("update --version 0.2.0")).code).toBe(0);
  expect(await status(host)).toMatchObject({ status: "succeeded", warnings: ["post_steps_failed"] });
  expect(await runningDigest(host)).toBe(digest("b"));
});

test(
  "the unit claims a request by rename, ignores .tmp, removes other requests and runs the update with the id of the dashboard",
  async () => {
    const host = await installed();
    await publish(host, "0.2.0", "b");
    await host.write("/opt/marquekey/update/requests/iupd_01KCCCCCCCCCCCCCCCCCCCCCCC.tmp", "schema=1\n");
    await request(host, ID, validRequest());
    await request(host, OTHER_ID, validRequest(OTHER_ID));
    const result = await host.exec("MARQUEKEY_UPDATE_UNIT=1 marquekey-admin update --claim");
    expect(result.code).toBe(0);
    expect(await status(host)).toMatchObject({ updateId: ID, source: "panel", status: "succeeded" });
    expect((await host.exec("ls /opt/marquekey/update/requests")).stdout.trim()).toBe(
      "iupd_01KCCCCCCCCCCCCCCCCCCCCCCC.tmp",
    );
    expect((await host.exec("ls /opt/marquekey/update/claimed | wc -l")).stdout.trim()).toBe("0");
    expect(await host.exists(`/opt/marquekey/update/status/${ID}.json`)).toBe(false);
    expect(await runningDigest(host)).toBe(digest("b"));
    const again = await host.exec("marquekey-admin update --claim");
    expect(again.code).toBe(0);
    expect((await finished(host)).filter((row) => row.updateId === ID).at(-1)).toMatchObject({ status: "succeeded" });
  },
  TIMEOUT,
);

test("a request with an unknown, repeated or missing key is request_invalid and its content shows nowhere", async () => {
  const host = await installed();
  const variants = [
    [...validRequest(), "secret_line=do-not-print-me"],
    [...validRequest(), "version=0.3.0"],
    validRequest().slice(0, 3),
  ];
  for (const lines of variants) {
    await request(host, ID, lines);
    expect((await host.exec("marquekey-admin update --claim")).code).not.toBe(0);
    const marker = await status(host, `/opt/marquekey/update/status/${ID}.json`);
    expect(marker).toMatchObject({ updateId: ID, status: "failed", failureCode: "request_invalid" });
  }
  const everything = `${await host.read(`/opt/marquekey/update/status/${ID}.json`)}${await host.read("/state/calls")}${await host.read("/state/finished")}`;
  expect(everything).not.toContain("do-not-print-me");
  expect(await host.exists(STATUS)).toBe(false);
});

test("a symlink, a FIFO, a hard link and a request of another owner are discarded without being read", async () => {
  const host = await installed();
  await host.write("/opt/marquekey/.docker/config.json", '{"auths":{"docker.io":{"auth":"top-secret-token"}}}');
  const requests = "/opt/marquekey/update/requests";
  const cases = [
    `ln -s /opt/marquekey/.docker/config.json ${requests}/${ID}.req`,
    `mkfifo ${requests}/${ID}.req && chown 10001 ${requests}/${ID}.req`,
    `printf 'schema=1\\n' >/tmp/linked && chown 10001 /tmp/linked && ln /tmp/linked ${requests}/${ID}.req`,
    `printf '${validRequest().join("\\n")}\\n' >${requests}/${ID}.req`,
  ];
  for (const command of cases) {
    expect((await host.exec(command)).code).toBe(0);
    const result = await host.exec("timeout 20 marquekey-admin update --claim");
    expect(result.code).not.toBe(0);
    expect(await status(host, `/opt/marquekey/update/status/${ID}.json`)).toMatchObject({
      failureCode: "request_invalid",
    });
    expect(`${result.stdout}${result.stderr}`).not.toContain("top-secret-token");
    expect(
      (await host.exec(`ls -A ${requests} /opt/marquekey/update/claimed | grep -c iupd || true`)).stdout.trim(),
    ).toBe("0");
  }
  expect(await host.read("/opt/marquekey/.docker/config.json")).toContain("top-secret-token");
});

test(
  "the unit refuses a request on a host with an external database or in HA",
  async () => {
    for (const setup of [
      "sed -i 's|^DATABASE_URL=.*|DATABASE_URL=postgres://app:pw-external-1234@db.example.test:5432/marquekey|; /^DATABASE_MIGRATION_URL=/d' /opt/marquekey/.env",
      "sed -i 's|^HA=.*|HA=yes|' /opt/marquekey/installer.env",
    ]) {
      const host = await installed();
      await publish(host, "0.2.0", "b");
      await host.exec(setup);
      await request(host, ID, validRequest());
      expect((await host.exec("marquekey-admin update --claim")).code).not.toBe(0);
      expect(await status(host, `/opt/marquekey/update/status/${ID}.json`)).toMatchObject({
        failureCode: "panel_not_allowed",
      });
      expect(await runningDigest(host)).toBe(digest("a"));
    }
  },
  TIMEOUT,
);

test(
  "with a console update holding the lock the unit only writes its marker and ends interrupted; --resume with the lock alive does nothing",
  async () => {
    const host = await installed();
    await publish(host, "0.2.0", "b");
    await host.exec("mkdir -p /opt/marquekey/.lock; /bin/sleep 60 & echo $! >/opt/marquekey/.lock/pid");
    await host.write(STATUS, '{"schema":1,"status":"running","step":"backing_up"}\n');
    await request(host, ID, validRequest());
    const claimed = await host.exec("marquekey-admin update --claim");
    expect(claimed.code).not.toBe(0);
    expect(await status(host, `/opt/marquekey/update/status/${ID}.json`)).toMatchObject({
      status: "failed",
      failureCode: "interrupted",
    });
    expect(await host.read(STATUS)).toBe('{"schema":1,"status":"running","step":"backing_up"}\n');
    const resumed = await host.admin("update --resume");
    expect(resumed.code).toBe(0);
    expect(resumed.stderr).toContain("nothing to resume");
    expect(await host.read(STATUS)).toBe('{"schema":1,"status":"running","step":"backing_up"}\n');
  },
  TIMEOUT,
);

test(
  "rollback_failed followed by --resume ends rolled_back, and a cut in migrating with the new server answering ends succeeded",
  async () => {
    const host = await installed();
    await publish(host, "0.2.0", "c");
    await host.write("/state/broken-migration", digest("c"));
    await host.exec("touch /state/fail-restore");
    expect((await host.admin("update --version 0.2.0")).code).not.toBe(0);
    expect(await status(host)).toMatchObject({ status: "failed", failureCode: "rollback_failed" });
    expect((await status(host)).failureMessage).toContain("update --resume");
    await host.exec("rm /state/fail-restore");
    const resumed = await host.admin("update --resume");
    expect(resumed.code).not.toBe(0);
    expect(await status(host)).toMatchObject({ status: "rolled_back" });
    expect(await host.read("/state/db")).toBe("row-before-update\n");
    expect(await runningDigest(host)).toBe(digest("a"));

    await host.exec("rm /state/broken-migration");
    await publish(host, "0.3.0", "d");
    expect((await host.admin("update --version 0.3.0")).code).toBe(0);
    const done = await host.read(STATUS);
    await host.write(
      STATUS,
      done.replace('"status":"succeeded","step":"started"', '"status":"running","step":"migrating"'),
    );
    const migrating = await host.admin("update --resume");
    expect(migrating.code).toBe(0);
    expect(await status(host)).toMatchObject({ status: "succeeded", toVersion: "0.3.0" });
    await host.write(
      STATUS,
      done.replace('"status":"succeeded","step":"started"', '"status":"running","step":"backing_up"'),
    );
    expect((await host.admin("update --resume")).code).not.toBe(0);
    expect(await status(host)).toMatchObject({ status: "failed", failureCode: "interrupted" });
  },
  TIMEOUT,
);

test(
  "a console update closes a pending request as superseded before its first status, and refuses while the unit runs",
  async () => {
    const host = await installed();
    await publish(host, "0.2.0", "b");
    await request(host, ID, validRequest());
    await host.exec("touch /state/unit-active");
    const refused = await host.admin("update --version 0.2.0");
    expect(refused.code).not.toBe(0);
    expect(refused.stderr).toContain("an update the dashboard asked for is running");
    await host.exec("rm /state/unit-active");
    expect((await host.admin("update --version 0.2.0")).code).toBe(0);
    const rows = await finished(host);
    expect(rows[0]).toMatchObject({ updateId: ID, status: "failed", failureCode: "superseded" });
    expect(rows.at(-1)).toMatchObject({ updateId: null, status: "succeeded" });
    expect(await host.exists(`/opt/marquekey/update/requests/${ID}.req`)).toBe(false);
  },
  TIMEOUT,
);

test(
  "curl | sh of a newer installer enters the update flow, the same version stays idempotent and an older one refuses",
  async () => {
    const host = await installed();
    const newer = await host.install(release("0.2.0", digest("b")), "--yes");
    expect(newer.code).toBe(0);
    expect(await status(host)).toMatchObject({ source: "console", status: "succeeded", toVersion: "0.2.0" });
    expect((await host.exec("ls /opt/marquekey/update/dumps/*.dump | wc -l")).stdout.trim()).toBe("1");
    expect((await host.install(release("0.2.0", digest("b")), "--yes")).code).toBe(0);
    expect((await host.exec("ls /opt/marquekey/update/dumps/*.dump | wc -l")).stdout.trim()).toBe("1");
    const older = await host.install(release("0.1.0"), "--yes");
    expect(older.code).not.toBe(0);
    expect(older.stderr).toContain("older than the installed 0.2.0");
  },
  TIMEOUT,
);

test(
  "the first update of an instance installed before this flow, with its run_update, takes the unversioned installer into the new flow",
  async () => {
    const host = await startHost();
    const template = await readFile(new URL("./testdata/marquekey.install.before-updates.sh", import.meta.url), "utf8");
    const old = renderInstaller(template, {
      version: "0.1.0",
      minimumVersion: "0.0.0",
      repository: REPOSITORY,
      installerUrl: INSTALLER_URL,
      updatesUrl: "",
      images: { server: `ghcr.io/marquekey/server@${digest("a")}`, ...(await pinnedImages()) },
    });
    expect((await host.install(old, "--yes --domain licenses.example.test")).code).toBe(0);
    const unversioned = INSTALLER_URL.replace("https://", "/state/www/");
    await host.write(unversioned, await release("0.2.0", digest("b")));
    await host.write(`${unversioned}.bundle`, "a sigstore bundle");
    const result = await host.admin("update --yes");
    expect(result.code).toBe(0);
    expect(await status(host)).toMatchObject({ status: "succeeded", fromVersion: "0.1.0", toVersion: "0.2.0" });
    expect((await host.exec("ls /opt/marquekey/update/dumps/*.dump | wc -l")).stdout.trim()).toBe("1");
    expect(await host.exists("/etc/systemd/system/marquekey-update.path")).toBe(true);
    expect(await runningDigest(host)).toBe(digest("b"));
  },
  TIMEOUT,
);

test(
  "update rollback goes back to the previous version with the dump, pauses signing and closes the undone row with its warnings before the rollback row",
  async () => {
    const host = await installed();
    await publish(host, "0.2.0", "b");
    await host.exec("touch /state/no-recovery-key");
    expect((await host.admin("update --version 0.2.0")).code).toBe(0);
    await host.exec("rm /state/no-recovery-key");
    await host.exec("printf 'row-after-update\\n' >>/state/db");
    await publish(host, "0.1.0", "a");
    expect((await host.admin("update rollback")).stderr).toContain("there is no terminal to confirm");
    expect(await runningDigest(host)).toBe(digest("b"));
    const rolled = await host.admin("update rollback --yes");
    expect(rolled.code).toBe(0);
    expect(rolled.stderr).toContain("everything written since then is lost");
    expect(await runningDigest(host)).toBe(digest("a"));
    expect(await host.read("/state/db")).toBe("row-before-update\n");
    expect((await host.read("/state/marked")).trim()).toMatch(/^iupd_[0-9A-Z]{26}$/);
    expect(await host.exists("/opt/marquekey/restore.pending")).toBe(false);
    const rows = await finished(host);
    expect(rows.at(-2)).toMatchObject({ status: "succeeded", toVersion: "0.2.0", warnings: ["offsite_backup_failed"] });
    expect(rows.at(-1)).toMatchObject({ source: "rollback", status: "succeeded", toVersion: "0.1.0", warnings: [] });
    expect(await host.read("/opt/marquekey/marquekey.sh")).toContain("VERSION='0.1.0'");
  },
  TIMEOUT,
);

test(
  "with an external database a failure leaves the server stopped, and update rollback --files brings the previous version back",
  async () => {
    const host = await installed();
    await host.exec(
      "sed -i 's|^DATABASE_URL=.*|DATABASE_URL=postgres://app:pw-external-1234@db.example.test:5432/marquekey|; /^DATABASE_MIGRATION_URL=/d' /opt/marquekey/.env",
    );
    await publish(host, "0.2.0", "c");
    await host.write("/state/broken-migration", digest("c"));
    expect((await host.admin("update --version 0.2.0")).stderr).toContain("there is no terminal to confirm");
    const failed = await host.admin("update --version 0.2.0 --yes");
    expect(failed.code).not.toBe(0);
    expect(await status(host)).toMatchObject({ status: "failed", failureCode: "migration_failed" });
    expect(await host.exists("/state/running/server")).toBe(false);
    await publish(host, "0.1.0", "a");
    expect((await host.admin("update rollback --files --yes")).code).toBe(0);
    expect(await runningDigest(host)).toBe(digest("a"));
    expect(await host.exists("/state/running/server")).toBe(true);
    expect(await host.exists("/state/marked")).toBe(false);
  },
  TIMEOUT,
);

test(
  "the dumps follow UPDATE_KEEP_DUMPS and UPDATE_DUMP_MAX_DAYS, and update config refuses values out of range",
  async () => {
    const host = await installed();
    expect((await host.admin("update config UPDATE_KEEP_DUMPS=11")).code).not.toBe(0);
    expect((await host.admin("update config SOMETHING=1")).code).not.toBe(0);
    expect((await host.admin("update config UPDATE_KEEP_DUMPS=1")).code).toBe(0);
    for (const [version, char] of [
      ["0.2.0", "b"],
      ["0.3.0", "c"],
    ] as const) {
      await publish(host, version, char);
      expect((await host.admin(`update --version ${version}`)).code).toBe(0);
    }
    const dumps = (await host.exec("ls /opt/marquekey/update/dumps")).stdout;
    expect(dumps).toContain("0.2.0-");
    expect(dumps).not.toContain("0.1.0-");
    await host.exec("touch -d '40 days ago' /opt/marquekey/update/dumps/*.meta");
    await publish(host, "0.4.0", "d");
    expect((await host.admin("update --version 0.4.0")).code).toBe(0);
    expect((await host.exec("ls /opt/marquekey/update/dumps")).stdout).not.toContain("0.2.0-");
    expect(await host.read("/opt/marquekey/installer.env")).toContain("UPDATE_KEEP_DUMPS=1\n");
  },
  TIMEOUT,
);

test("the heartbeat rewrites host.json without requests, and a host without systemd writes none", async () => {
  const host = await installed();
  await host.exec("rm /opt/marquekey/update/status/host.json");
  expect((await host.admin("update --heartbeat")).code).toBe(0);
  expect(await status(host, "/opt/marquekey/update/status/host.json")).toMatchObject({ version: "0.1.0" });
  await host.exec("rm -rf /run/systemd/system /opt/marquekey/update/status/host.json");
  expect((await host.admin("update --heartbeat")).code).toBe(0);
  expect(await host.exists("/opt/marquekey/update/status/host.json")).toBe(false);
});

test("kek rotate: new key with the previous kept, restart, re-wrap, backup; --finish checks in a fresh container", async () => {
  const host = await installed();
  const before = await host.env();
  await host.exec(": >/state/admin-calls");
  const rotated = await host.admin("kek rotate");
  expect(rotated.code).toBe(0);
  const during = await host.env();
  expect(during.MARQUEKEY_KEK_PREVIOUS).toBe(before.MARQUEKEY_KEK);
  expect(during.MARQUEKEY_KEK).not.toBe(before.MARQUEKEY_KEK);
  expect(await host.read("/state/data-kek")).toBe(during.MARQUEKEY_KEK ?? "");
  expect((await host.read("/state/admin-calls")).split("\n").filter(Boolean)).toEqual(["kek rotate", "backup now"]);
  expect((await host.admin("kek rotate --finish")).code).toBe(0);
  expect((await host.env()).MARQUEKEY_KEK_PREVIOUS).toBeUndefined();
  expect(await host.exists("/opt/marquekey/kek-rotation")).toBe(false);
});

test("a second command while another holds the lock refuses, and a stale lock is taken over", async () => {
  const host = await installed();
  await host.exec("mkdir -p /opt/marquekey/.lock; /bin/sleep 60 & echo $! >/opt/marquekey/.lock/pid");
  const env = await host.env();
  for (const command of ["kek rotate", "kek rotate --finish"]) {
    const refused = await host.admin(command);
    expect(refused.code).not.toBe(0);
    expect(refused.stderr).toContain("is changing this instance; wait for it to finish");
  }
  expect(await host.env()).toEqual(env);
  await host.exec("echo 999999 >/opt/marquekey/.lock/pid");
  const resumed = await host.admin("kek rotate");
  expect(resumed.code).toBe(0);
  expect(resumed.stderr).toContain("Removing the lock of process");
});

test(
  "an update keeps the trustedProxyHops the operator set and moves a single DATABASE_URL to a runtime login apart",
  async () => {
    const host = await installed();
    await host.write("/state/db-hops", "2\n");
    const env = await host.env();
    const owner = `postgres://marquekey:${env.POSTGRES_PASSWORD}@postgres:5432/marquekey`;
    await host.write(
      "/opt/marquekey/.env",
      Object.entries({ ...env, DATABASE_URL: owner })
        .filter(([name]) => name !== "DATABASE_MIGRATION_URL")
        .map(([name, value]) => `${name}=${value}\n`)
        .join(""),
    );
    await publish(host, "0.2.0", "b");
    expect((await host.admin("update --version 0.2.0")).code).toBe(0);
    expect((await host.read("/state/server-hops")).trim()).toBe("2");
    const after = await host.env();
    expect(after.DATABASE_MIGRATION_URL).toBe(owner);
    expect(after.DATABASE_URL).toMatch(/^postgres:\/\/marquekey_app:[0-9a-f]{64}@postgres:5432\/marquekey$/);
  },
  TIMEOUT,
);

test(
  "update rollback after kek rotate --finish puts back the .env of the dump, refuses without the dump, and --resume finishes a cut rollback",
  async () => {
    const host = await installed();
    const before = await host.env();
    await publish(host, "0.2.0", "b");
    expect((await host.admin("update --version 0.2.0")).code).toBe(0);
    expect((await host.admin("kek rotate")).code).toBe(0);
    expect((await host.admin("kek rotate --finish")).code).toBe(0);
    expect((await host.env()).MARQUEKEY_KEK).not.toBe(before.MARQUEKEY_KEK);
    await publish(host, "0.1.0", "a");
    await host.exec("mv /opt/marquekey/update/dumps/*.dump /tmp/kept.dump");
    const refused = await host.admin("update rollback --yes");
    expect(refused.code).not.toBe(0);
    expect(refused.stderr).toContain("the dump of the update is gone");
    await host.exec("cd /opt/marquekey/update/dumps && mv /tmp/kept.dump \"$(ls *.meta | sed 's/meta$/dump/')\"");
    await host.exec("touch /state/fail-restore");
    expect((await host.admin("update rollback --yes")).code).not.toBe(0);
    expect(await status(host)).toMatchObject({ source: "rollback", status: "failed", failureCode: "rollback_failed" });
    await host.exec("rm /state/fail-restore");
    const resumed = await host.admin("update --resume");
    expect(resumed.code).toBe(0);
    expect(await status(host)).toMatchObject({ source: "rollback", status: "succeeded", toVersion: "0.1.0" });
    expect(await runningDigest(host)).toBe(digest("a"));
    expect((await host.env()).MARQUEKEY_KEK).toBe(before.MARQUEKEY_KEK);
    expect(await host.env()).toEqual(before);
    expect(await host.mode("/opt/marquekey/.env")).toBe("600");
  },
  TIMEOUT,
);

test(
  "an automatic rollback puts back the .env of before the update",
  async () => {
    const host = await installed();
    const env = await host.env();
    const owner = `postgres://marquekey:${env.POSTGRES_PASSWORD}@postgres:5432/marquekey`;
    await host.write(
      "/opt/marquekey/.env",
      Object.entries({ ...env, DATABASE_URL: owner })
        .filter(([name]) => name !== "DATABASE_MIGRATION_URL")
        .map(([name, value]) => `${name}=${value}\n`)
        .join(""),
    );
    await host.exec("chmod 600 /opt/marquekey/.env");
    const single = await host.env();
    await publish(host, "0.2.0", "c");
    await host.write("/state/broken-migration", digest("c"));
    expect((await host.admin("update --version 0.2.0")).code).not.toBe(0);
    expect(await status(host)).toMatchObject({ status: "rolled_back" });
    expect(await host.env()).toEqual(single);
  },
  TIMEOUT,
);

test("update rollback keeps the console guards: it refuses while the dashboard update runs", async () => {
  const host = await installed();
  await publish(host, "0.2.0", "b");
  expect((await host.admin("update --version 0.2.0")).code).toBe(0);
  await host.exec("touch /state/unit-active");
  const refused = await host.admin("update rollback --yes");
  expect(refused.code).not.toBe(0);
  expect(refused.stderr).toContain("an update the dashboard asked for is running");
  expect(await runningDigest(host)).toBe(digest("b"));
});

test("an installer piped into sh still enters the update flow", async () => {
  const host = await installed();
  await host.write("/install.sh", await release("0.2.0", digest("b")));
  const piped = await host.exec("cat /install.sh | sh -s -- --yes");
  expect(piped.code).toBe(0);
  expect(await status(host)).toMatchObject({ status: "succeeded", toVersion: "0.2.0" });
  expect(await runningDigest(host)).toBe(digest("b"));
});

test("release.yml renders the installer with the URL of the installer host", async () => {
  const workflow = await readFile(new URL("../../.github/workflows/release.yml", import.meta.url), "utf8");
  const urls = [...workflow.matchAll(/--installer-url (\S+)/g)].map((match) => match[1]);
  expect(urls.length).toBeGreaterThan(0);
  expect(urls.every((url) => url === "https://get.marquekey.com/install.sh")).toBe(true);
});

test(
  "a dashboard request claimed while a console update holds the lock compares versions after the lock and never updates twice",
  async () => {
    const host = await installed();
    await publish(host, "0.2.0", "b");
    await request(host, ID, validRequest());
    const holder = (await host.exec("/bin/sleep 600 >/dev/null 2>&1 & echo $!")).stdout.trim();
    await host.exec(
      `mkdir -p /opt/marquekey/.lock && echo ${holder} >/opt/marquekey/.lock/pid && touch /state/real-sleep`,
    );
    await host.exec(
      "(marquekey-admin update --claim >/tmp/claim.log 2>&1; echo $? >/tmp/claim.code) >/dev/null 2>&1 &",
    );
    for (let attempt = 0; attempt < 50 && !(await host.exists(`/opt/marquekey/update/status/${ID}.json`)); attempt++) {
      await host.exec("/bin/sleep 0.2");
    }
    expect(await status(host, `/opt/marquekey/update/status/${ID}.json`)).toMatchObject({ fromVersion: "0.1.0" });
    await host.exec("rm /state/real-sleep");
    const fromConsole = await host.exec(`MARQUEKEY_LOCK_OWNER=${holder} marquekey-admin update --version 0.2.0`);
    expect(fromConsole.code).toBe(0);
    await host.exec(`touch /state/real-sleep && kill ${holder}; echo 999999 >/opt/marquekey/.lock/pid`);
    for (let attempt = 0; attempt < 100 && !(await host.exists("/tmp/claim.code")); attempt++) {
      await host.exec("/bin/sleep 0.2");
    }
    expect((await host.read("/tmp/claim.code")).trim()).not.toBe("0");
    expect(await status(host)).toMatchObject({ updateId: ID, status: "failed", failureCode: "version_not_newer" });
    expect((await host.exec("ls /opt/marquekey/update/dumps/*.dump | wc -l")).stdout.trim()).toBe("1");
    expect((await host.exec("ls /opt/marquekey/update/dumps")).stdout).not.toMatch(/0\.2\.0-/);
    expect(await runningDigest(host)).toBe(digest("b"));
    expect((await finished(host)).filter((row) => row.updateId === ID).at(-1)).toMatchObject({
      status: "failed",
      failureCode: "version_not_newer",
    });
  },
  TIMEOUT,
);

test(
  "a cut rollback finishes with --resume without the network, with the installer kept next to the dump, and a second rollback refuses",
  async () => {
    const host = await installed();
    const before = await host.env();
    await publish(host, "0.2.0", "b");
    expect((await host.admin("update --version 0.2.0")).code).toBe(0);
    expect((await host.exec("ls /opt/marquekey/update/dumps/*.installer.sh | wc -l")).stdout.trim()).toBe("1");
    await host.exec("touch /state/fail-restore");
    expect((await host.admin("update rollback --yes")).code).not.toBe(0);
    expect(await status(host)).toMatchObject({ source: "rollback", failureCode: "rollback_failed" });
    await host.exec("rm /state/fail-restore; rm -rf /state/www");
    await host.exec(": >/state/calls");
    const resumed = await host.admin("update --resume");
    expect(resumed.code).toBe(0);
    expect(await status(host)).toMatchObject({ source: "rollback", status: "succeeded", toVersion: "0.1.0" });
    expect(await host.read("/state/calls")).not.toContain("curl -fsSL");
    expect(await runningDigest(host)).toBe(digest("a"));
    expect(await host.env()).toEqual(before);
    const again = await host.admin("update rollback --yes");
    expect(again.code).not.toBe(0);
    expect(again.stderr).toContain("the instance already runs 0.1.0; there is no update to undo");
  },
  TIMEOUT,
);

test("a request with a start timeout with leading zeros or a malformed id file name is refused before anything runs", async () => {
  const host = await installed();
  await publish(host, "0.2.0", "b");
  await request(host, ID, ["schema=1", `update_id=${ID}`, "version=0.2.0", "start_timeout_seconds=000099"]);
  expect((await host.exec("marquekey-admin update --claim")).code).not.toBe(0);
  expect(await status(host, `/opt/marquekey/update/status/${ID}.json`)).toMatchObject({
    failureCode: "request_invalid",
  });
  expect(await runningDigest(host)).toBe(digest("a"));
  const bad = "iupd_01KAAAAAAAAAAAAAAAAAAAAA!A";
  await request(host, bad, validRequest(bad), `${bad}.req`);
  await host.exec(": >/state/finished");
  expect((await host.exec("marquekey-admin update --claim")).code).toBe(0);
  expect(await host.exists(`/opt/marquekey/update/status/${bad}.json`)).toBe(false);
  expect(await host.read("/state/finished")).toBe("");
});

test("curl | sh of a newer installer writes its status before asking, and a refusal ends interrupted with nothing changed", async () => {
  const host = await installed();
  const refused = await host.install(release("0.2.0", digest("b")), "");
  expect(refused.code).not.toBe(0);
  expect(await status(host)).toMatchObject({ source: "console", status: "failed", failureCode: "interrupted" });
  expect((await host.exec("ls /opt/marquekey/update/dumps | wc -l")).stdout.trim()).toBe("0");
  expect(await runningDigest(host)).toBe(digest("a"));
});

test(
  "a rollback whose installer cannot be downloaded changes nothing and the boot resume never restores it later",
  async () => {
    const host = await installed();
    await publish(host, "0.2.0", "b");
    expect((await host.admin("update --version 0.2.0")).code).toBe(0);
    await host.exec("printf 'row-after-update\\n' >>/state/db");
    await host.exec("rm -f /opt/marquekey/update/dumps/*.installer.sh; rm -rf /state/www");
    expect((await host.admin("update rollback --yes")).code).not.toBe(0);
    expect(await status(host)).toMatchObject({
      source: "rollback",
      status: "failed",
      failureCode: "version_unavailable",
    });
    expect(await runningDigest(host)).toBe(digest("b"));
    expect(await host.exists("/state/running/server")).toBe(true);
    await publish(host, "0.1.0", "a");
    expect((await host.admin("update --resume --if-needed")).code).toBe(0);
    expect((await host.admin("update --resume")).stderr).toContain("There is no update to resume.");
    expect(await runningDigest(host)).toBe(digest("b"));
    expect(await host.read("/state/db")).toContain("row-after-update");
  },
  TIMEOUT,
);

test(
  "the boot resume leaves a failed rollback to the operator, and only the console resumes it",
  async () => {
    const host = await installed();
    await publish(host, "0.2.0", "b");
    expect((await host.admin("update --version 0.2.0")).code).toBe(0);
    await host.exec("touch /state/fail-restore");
    expect((await host.admin("update rollback --yes")).code).not.toBe(0);
    expect(await status(host)).toMatchObject({ failureCode: "rollback_failed", step: "rolling_back" });
    await host.exec("rm /state/fail-restore");
    expect((await host.admin("update --resume --if-needed")).code).toBe(0);
    expect(await status(host)).toMatchObject({ failureCode: "rollback_failed" });
    expect((await host.admin("update --resume")).code).toBe(0);
    expect(await status(host)).toMatchObject({ source: "rollback", status: "succeeded" });
  },
  TIMEOUT,
);

test("a curl | sh confirmation cut by a hangup closes its status as interrupted", async () => {
  const host = await installed();
  await host.write("/install.sh", await release("0.2.0", digest("b")));
  await host.exec(
    "mkfifo /tmp/keyboard; (/bin/sleep 600 >/tmp/keyboard &); setsid script -qec 'sh /install.sh' /dev/null </tmp/keyboard >/dev/null 2>&1 &",
  );
  for (let attempt = 0; attempt < 50; attempt++) {
    if ((await host.read(STATUS)).includes('"toVersion":"0.2.0"')) {
      break;
    }
    await host.exec("/bin/sleep 0.2");
  }
  expect(await status(host)).toMatchObject({ status: "running", toVersion: "0.2.0" });
  await host.exec("pkill -HUP -f 'sh /tmp/tmp' ; pkill -HUP -f 'sh /install.sh'");
  for (let attempt = 0; attempt < 50 && (await status(host)).status === "running"; attempt++) {
    await host.exec("/bin/sleep 0.2");
  }
  expect(await status(host)).toMatchObject({ status: "failed", failureCode: "interrupted" });
  expect(await runningDigest(host)).toBe(digest("a"));
});

test(
  "after an automatic rollback, update rollback without --to names the versions it can go back to, and an external database keeps the retention",
  async () => {
    const host = await installed();
    await publish(host, "0.2.0", "c");
    await host.write("/state/broken-migration", digest("c"));
    expect((await host.admin("update --version 0.2.0")).code).not.toBe(0);
    const refused = await host.admin("update rollback --yes");
    expect(refused.code).not.toBe(0);
    expect(refused.stderr).toContain("update rollback --to X.Y.Z with one of: 0.1.0");
    const external = await installed();
    await external.exec(
      "sed -i 's|^DATABASE_URL=.*|DATABASE_URL=postgres://app:pw-external-1234@db.example.test:5432/marquekey|; /^DATABASE_MIGRATION_URL=/d' /opt/marquekey/.env",
    );
    expect((await external.admin("update config UPDATE_KEEP_DUMPS=1")).code).toBe(0);
    for (const [version, char] of [
      ["0.2.0", "b"],
      ["0.3.0", "c"],
    ] as const) {
      await publish(external, version, char);
      expect((await external.admin(`update --version ${version} --yes`)).code).toBe(0);
    }
    expect((await external.exec("ls /opt/marquekey/update/dumps")).stdout.trim().split("\n").sort()).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/^0\.2\.0-.*\.meta$/),
        expect.stringMatching(/^0\.2\.0-.*\.installer\.sh$/),
      ]),
    );
    expect((await external.exec("ls /opt/marquekey/update/dumps")).stdout).not.toContain("0.1.0-");
  },
  TIMEOUT,
);

test(
  "a rollback whose old version does not start is finished by update --resume, with the old version up, its data and its .env",
  async () => {
    const host = await installed();
    const before = await host.env();
    await publish(host, "0.2.0", "b");
    expect((await host.admin("update --version 0.2.0")).code).toBe(0);
    await host.exec("printf 'row-after-update\\n' >>/state/db");
    await host.write("/state/broken-migration", digest("a"));
    const failed = await host.admin("update rollback --yes");
    expect(failed.code).not.toBe(0);
    expect(await status(host)).toMatchObject({
      source: "rollback",
      status: "failed",
      step: "migrating",
      failureCode: "rollback_failed",
    });
    expect(await host.exists("/state/running/server")).toBe(false);
    await host.exec("rm /state/broken-migration");
    expect((await host.admin("update --resume --if-needed")).code).toBe(0);
    expect(await host.exists("/state/running/server")).toBe(false);
    const resumed = await host.admin("update --resume");
    expect(resumed.code).toBe(0);
    expect(await status(host)).toMatchObject({ source: "rollback", status: "succeeded", toVersion: "0.1.0" });
    expect(await host.exists("/state/running/server")).toBe(true);
    expect(await runningDigest(host)).toBe(digest("a"));
    expect(await host.read("/state/db")).toBe("row-before-update\n");
    expect(await host.env()).toEqual(before);
  },
  TIMEOUT,
);

test(
  "a rollback cut after the old version started is never restored again by the boot resume",
  async () => {
    const host = await installed();
    await publish(host, "0.2.0", "b");
    expect((await host.admin("update --version 0.2.0")).code).toBe(0);
    expect((await host.admin("update rollback --yes")).code).toBe(0);
    const done = await host.read(STATUS);
    for (const step of ["started", "migrating"]) {
      await host.write(
        STATUS,
        done.replace('"status":"succeeded","step":"started"', `"status":"running","step":"${step}"`),
      );
      await host.exec(`printf 'row-after-rollback-${step}\\n' >>/state/db`);
      if (step === "started") {
        await host.write("/opt/marquekey/marquekey.sh", await release("0.2.0", digest("b")));
      }
      expect((await host.admin("update --resume --if-needed")).code).toBe(0);
      expect(await host.read("/state/db")).toContain(`row-after-rollback-${step}`);
      expect(await status(host)).toMatchObject({ source: "rollback", status: "succeeded", toVersion: "0.1.0" });
      expect(await runningDigest(host)).toBe(digest("a"));
      expect(await host.exists("/state/running/server")).toBe(true);
    }
    expect(await host.read("/opt/marquekey/marquekey.sh")).toContain("VERSION='0.1.0'");
  },
  TIMEOUT,
);
