import { afterAll, beforeEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, readdir, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ssoConnections } from "@marquekey/db/enterprise/sso";
import { instanceUpdateState, instanceUpdates } from "@marquekey/db/instance-updates";
import { notificationEvents } from "@marquekey/db/notifications";
import { sessions } from "@marquekey/db/sessions";
import { instanceSettings } from "@marquekey/db/settings";
import { fixtureId, seededRandom } from "@marquekey/db/testing/fixtures";
import { eq, like } from "drizzle-orm";
import { renderReleaseFiles } from "../../../../tools/install/install.render.ts";
import { runCommand } from "../admin.ts";
import { type AdminIo, discoverAdminCommands } from "../infra/admin.registry.ts";
import { createOutboundHttp, publicOutboundNetwork } from "../infra/outbound-http.ts";
import { runConcurrently, type TestPrincipal, useHarness } from "../infra/testing.ts";
import { claimThreshold, runUpdateCheck } from "./instance-updates.check.ts";
import { readReleaseOrigin } from "./instance-updates.origin.ts";
import { readUpdates, type StatusFile, syncUpdateStatus } from "./instance-updates.service.ts";
import { TestSigstore } from "./instance-updates.test-sigstore.ts";

const harness = useHarness("instance_updates");
const random = seededRandom("instance-updates");
const REPOSITORY = "example-org/example-repo";
const UPDATES_URL = "https://get.example.test/releases";
const INSTALLED = "1.2.0";
const operator: TestPrincipal = {
  vendorId: fixtureId(random, "ven_"),
  mode: "test",
  resellerId: null,
  isOperator: true,
};
const identityOf = (tag: string, repository = REPOSITORY) =>
  `https://github.com/${repository}/.github/workflows/release.yml@refs/tags/${tag}`;
const directories: string[] = [];
let original: typeof harness.deps | null = null;
let sigstore: TestSigstore;
let served: Map<string, string>;
let fetched: string[];
let directory: string;

afterAll(async () => {
  for (const path of directories) {
    await rm(path, { recursive: true, force: true });
  }
});

async function setSetting(key: string, value: unknown) {
  await harness.db
    .insert(instanceSettings)
    .values({ key, value, updatedAt: harness.clock.now() })
    .onConflictDoUpdate({ target: instanceSettings.key, set: { value } });
}

function manifestOf(overrides: Record<string, unknown> = {}) {
  return {
    schema: 1,
    version: "1.4.0",
    channel: "stable",
    minimumVersion: "1.0.0",
    releasedAt: "2026-11-15T10:00:00Z",
    notes: "Faster checks",
    priority: "standard",
    previousPriorities: {},
    postgresMajor: 18,
    ...overrides,
  };
}

function publish(manifest: unknown, options: { tag?: string; identity?: string; body?: string } = {}) {
  const body = options.body ?? JSON.stringify(manifest);
  const version = (manifest as { version: string }).version;
  served.set(`${UPDATES_URL}/release-manifest.json`, body);
  served.set(
    `${UPDATES_URL}/release-manifest.json.sigstore.json`,
    sigstore.sign(body, {
      identity: options.identity ?? identityOf(options.tag ?? `v${version}`),
      at: harness.clock.now(),
    }),
  );
}

async function writeHost(overrides: Record<string, unknown> = {}) {
  await writeFile(
    join(directory, "status", "host.json"),
    JSON.stringify({
      schema: 1,
      unit: "marquekey-update",
      version: INSTALLED,
      database: "own",
      ha: false,
      seenAt: harness.clock.now().toISOString(),
      ...overrides,
    }),
  );
  await syncUpdateStatus(harness.deps);
}

async function writeStatus(name: string, status: Partial<StatusFile>) {
  await writeFile(
    join(directory, "status", name),
    JSON.stringify({
      schema: 1,
      updateId: null,
      consoleKey: null,
      source: "panel",
      fromVersion: INSTALLED,
      toVersion: "1.4.0",
      status: "running",
      step: null,
      failureCode: null,
      failureMessage: null,
      warnings: [],
      startedAt: harness.clock.now().toISOString(),
      updatedAt: harness.clock.now().toISOString(),
      ...status,
    }),
  );
}

async function forgetCheck() {
  await harness.db.update(instanceUpdateState).set({ checkedAt: null });
}

async function noticesOf(prefix: string) {
  const rows = await harness.db
    .select({ type: notificationEvents.type, data: notificationEvents.data })
    .from(notificationEvents)
    .where(like(notificationEvents.type, `${prefix}%`));
  return rows;
}

beforeEach(async () => {
  original ??= { ...harness.deps };
  sigstore = new TestSigstore();
  served = new Map();
  fetched = [];
  directory = await mkdtemp(join(tmpdir(), "marquekey-updates-"));
  directories.push(directory);
  await mkdir(join(directory, "requests"));
  await mkdir(join(directory, "status"));
  await harness.db.delete(instanceUpdates);
  await harness.db.delete(instanceUpdateState);
  await harness.db.delete(notificationEvents);
  await harness.db.delete(instanceSettings).where(like(instanceSettings.key, "updates.%"));
  Object.assign(harness.deps, {
    config: {
      ...original.config,
      MARQUEKEY_VERSION: INSTALLED,
    },
    updates: { directory, trust: sigstore.trust, origin: { updatesUrl: UPDATES_URL, repository: REPOSITORY } },
    outbound: {
      ...original.outbound,
      fetch: async (input: string | URL) => {
        fetched.push(String(input));
        const body = served.get(String(input));
        return body === undefined ? new Response("missing", { status: 404 }) : new Response(body);
      },
    },
  });
});

test("the job keeps the verified version, and reading the page or signing in never checks", async () => {
  publish(manifestOf());
  expect((await harness.request(operator, "GET", "/v1/updates")).status).toBe(200);
  expect(fetched).toEqual([]);
  await runUpdateCheck(harness.deps);
  expect(fetched).toHaveLength(2);
  const updates = await readUpdates(harness.deps);
  expect(updates.available).toEqual({
    version: "1.4.0",
    notes: "Faster checks",
    releasedAt: "2026-11-15T10:00:00Z",
    priority: "standard",
    minimumVersion: "1.0.0",
  });
  expect(updates.updateCommand).toBe("sudo marquekey-admin update --version 1.4.0");
  expect((await noticesOf("update.")).map((row) => row.type)).toEqual(["update.available"]);
});

test("the manifest the real renderer writes is the one the instance accepts", async () => {
  const files = await renderReleaseFiles({
    version: "1.5.0",
    serverImage: `ghcr.io/marquekey/server@sha256:${"a".repeat(64)}`,
    repository: REPOSITORY,
    installerUrl: "https://get.example.test/install.sh",
    updatesUrl: UPDATES_URL,
    priority: "urgent",
    notes: "Rendered",
    previous: null,
    releasedAt: harness.clock.now(),
  });
  const body = files["release-manifest.json"] ?? "";
  publish(JSON.parse(body), { body });
  await runUpdateCheck(harness.deps);
  expect((await readUpdates(harness.deps)).available).toMatchObject({ version: "1.5.0", priority: "urgent" });
});

test("the first check wins with checked_at empty, and two replicas inside the interval check once", async () => {
  publish(manifestOf());
  await runConcurrently(2, () => runUpdateCheck(harness.deps));
  expect(fetched).toHaveLength(2);
  harness.clock.advance(59 * 60_000);
  await runUpdateCheck(harness.deps);
  expect(fetched).toHaveLength(2);
  harness.clock.advance(2 * 60_000);
  await runUpdateCheck(harness.deps);
  expect(fetched).toHaveLength(4);
});

test("a tick at the boundary of the interval checks even if it runs seconds earlier than the last one did", async () => {
  publish(manifestOf());
  await setSetting("updates.checkIntervalMinutes", 15);
  harness.clock.advance(7_000);
  await runConcurrently(2, () => runUpdateCheck(harness.deps));
  expect(fetched).toHaveLength(2);
  harness.clock.advance(15 * 60_000 - 5_000);
  await runConcurrently(2, () => runUpdateCheck(harness.deps));
  expect(fetched).toHaveLength(4);
  await setSetting("updates.checkIntervalMinutes", 20);
  harness.clock.advance(15 * 60_000);
  await runUpdateCheck(harness.deps);
  expect(fetched).toHaveLength(4);
  harness.clock.advance(15 * 60_000);
  await runUpdateCheck(harness.deps);
  expect(fetched).toHaveLength(6);
});

test("claimThreshold rounds the interval up to whole cron periods and compares against the scheduled tick", () => {
  const tick = new Date("2026-01-01T01:00:04.000Z");
  expect(claimThreshold(tick, 15).toISOString()).toBe("2026-01-01T01:00:00.000Z");
  expect(claimThreshold(tick, 60).toISOString()).toBe("2026-01-01T00:15:00.000Z");
  expect(claimThreshold(tick, 20).toISOString()).toBe("2026-01-01T00:45:00.000Z");
});

test("an origin that does not answer shows nothing and, after the failed checks of the setting, notifies the operator", async () => {
  await setSetting("updates.failedChecksBeforeNotice", 3);
  for (let check = 1; check <= 3; check++) {
    await forgetCheck();
    await runUpdateCheck(harness.deps);
    expect((await readUpdates(harness.deps)).available).toBeNull();
  }
  expect(await noticesOf("update.checks_failing")).toEqual([
    { type: "update.checks_failing", data: { failedChecks: 3 } },
  ]);
  publish(manifestOf());
  await forgetCheck();
  await runUpdateCheck(harness.deps);
  const [state] = await harness.db.select().from(instanceUpdateState);
  expect(state?.failedChecks).toBe(0);
});

test("a manifest of another identity, another tag, another channel, schema 2 or over 64 KiB is not offered", async () => {
  const cases: [Record<string, unknown>, Parameters<typeof publish>[1]][] = [
    [manifestOf(), { identity: identityOf("v1.4.0", "someone/example-repo") }],
    [manifestOf(), { identity: identityOf("v1.4.0").replace("release.yml", "ci.yml") }],
    [manifestOf(), { tag: "v1.3.0" }],
    [manifestOf({ channel: "rc" }), {}],
    [manifestOf({ schema: 2 }), {}],
    [manifestOf({ notes: "x".repeat(3000), padding: "y".repeat(70_000) }), {}],
  ];
  for (const [manifest, options] of cases) {
    publish(manifest, options);
    await forgetCheck();
    await runUpdateCheck(harness.deps);
    expect((await readUpdates(harness.deps)).available).toBeNull();
  }
  const foreign = new TestSigstore();
  const body = JSON.stringify(manifestOf());
  served.set(`${UPDATES_URL}/release-manifest.json`, body);
  served.set(
    `${UPDATES_URL}/release-manifest.json.sigstore.json`,
    foreign.sign(body, { identity: identityOf("v1.4.0"), at: harness.clock.now() }),
  );
  await forgetCheck();
  await runUpdateCheck(harness.deps);
  expect((await readUpdates(harness.deps)).available).toBeNull();
  const [state] = await harness.db.select().from(instanceUpdateState);
  expect(state?.failedChecks).toBe(7);
});

test("an old manifest well signed does not hide the newer version, with the installed below or above it", async () => {
  publish(manifestOf({ version: "1.4.0" }));
  await runUpdateCheck(harness.deps);
  publish(manifestOf({ version: "1.3.0" }));
  await forgetCheck();
  await runUpdateCheck(harness.deps);
  expect((await readUpdates(harness.deps)).available?.version).toBe("1.4.0");
  harness.deps.config = { ...harness.deps.config, MARQUEKEY_VERSION: "1.4.0" };
  await forgetCheck();
  await runUpdateCheck(harness.deps);
  expect((await readUpdates(harness.deps)).available).toBeNull();
});

test("a security release, or a skipped one, notifies update.security_available once per version", async () => {
  publish(manifestOf({ previousPriorities: { "1.3.0": "security" } }));
  await runUpdateCheck(harness.deps);
  await forgetCheck();
  await runUpdateCheck(harness.deps);
  expect((await readUpdates(harness.deps)).available?.priority).toBe("security");
  expect((await noticesOf("update.")).map((row) => row.type)).toEqual(["update.security_available"]);
});

test("in cloud, with updates.enabled off and without UPDATES_URL there is no check", async () => {
  publish(manifestOf());
  await setSetting("updates.enabled", false);
  await runUpdateCheck(harness.deps);
  await setSetting("updates.enabled", true);
  await setSetting("instance.profile", "cloud");
  await runUpdateCheck(harness.deps);
  expect((await readUpdates(harness.deps)).panel.reason).toBe("cloud");
  await harness.db.delete(instanceSettings).where(eq(instanceSettings.key, "instance.profile"));
  harness.deps.updates = { ...harness.deps.updates, origin: { updatesUrl: null, repository: REPOSITORY } };
  await runUpdateCheck(harness.deps);
  expect((await readUpdates(harness.deps)).panel.reason).toBe("not_configured");
  expect(fetched).toEqual([]);
});

test("an UPDATES_URL that resolves to a private address is never contacted", async () => {
  const connections: string[] = [];
  const network = publicOutboundNetwork({
    blockedAddresses: () => [],
    plainHttpAllowlist: [],
    labResolve: async () => ["10.1.2.3"],
    limits: async () => ({ timeoutMs: 1000, maxBytes: 65_536, maxRedirects: 0 }),
  });
  harness.deps.outbound = createOutboundHttp({
    ...network,
    connectTo: (address, port) => {
      connections.push(address);
      return { host: address, port };
    },
  });
  await runUpdateCheck(harness.deps);
  expect(connections).toEqual([]);
  const [state] = await harness.db.select().from(instanceUpdateState);
  expect(state?.failedChecks).toBe(1);
});

async function readyToUpdate() {
  publish(manifestOf());
  await runUpdateCheck(harness.deps);
  await writeHost();
}

test("the operator asks for the update: the request is left for the host before the 202, and a second one gets 409", async () => {
  await readyToUpdate();
  const responses = await runConcurrently(2, () => harness.request(operator, "POST", "/v1/updates"));
  expect(responses.map((result) => (result.status === "fulfilled" ? result.value.status : 0)).sort()).toEqual([
    202, 409,
  ]);
  const [row] = await harness.db.select().from(instanceUpdates);
  expect(row).toMatchObject({ status: "pending", source: "panel", fromVersion: INSTALLED, toVersion: "1.4.0" });
  expect(await readdir(join(directory, "requests"))).toEqual([`${row?.id}.req`]);
  const request = await readFile(join(directory, "requests", `${row?.id}.req`), "utf8");
  expect(request.trim().split("\n").sort()).toEqual(
    ["schema=1", `update_id=${row?.id}`, "version=1.4.0", "start_timeout_seconds=300"].sort(),
  );
});

test("without a fresh reauthentication, or with one by SSO, the request is refused", async () => {
  await readyToUpdate();
  const stale = { ...operator, authenticatedAt: new Date(harness.clock.now().getTime() - 3_600_000) };
  expect((await harness.request(stale, "POST", "/v1/updates")).status).toBe(403);
  const vendorId = fixtureId(random, "ven_");
  const user = await harness.createUser({ vendorId, role: "owner", isOperator: true });
  const ssoConnectionId = fixtureId(random, "sso_");
  await harness.db
    .insert(ssoConnections)
    .values({ id: ssoConnectionId, vendorId, protocol: "oidc", name: "Vendor IdP", status: "active", config: {} });
  const { browser } = await harness.signIn(user);
  await harness.db
    .update(sessions)
    .set({
      authMethod: "sso",
      ssoConnectionId,
      vendorId,
      secondFactorAt: harness.clock.now(),
      reauthenticatedAt: harness.clock.now(),
      reauthMethod: "sso",
    })
    .where(eq(sessions.userId, user.userId));
  const bySso = await browser.request("POST", "/v1/updates");
  expect([bySso.status, (bySso.json as { code?: string }).code]).toEqual([403, "reauth_required"]);
  const owner: TestPrincipal = { vendorId: fixtureId(random, "ven_"), mode: "test", resellerId: null };
  expect((await harness.request(owner, "POST", "/v1/updates")).status).toBe(403);
  expect((await harness.request(owner, "GET", "/v1/updates")).status).toBe(403);
  expect(await harness.db.select().from(instanceUpdates)).toEqual([]);
});

test("without a newer version the request is update_not_available, and with a reason panel_update_unavailable", async () => {
  await writeHost();
  const none = await harness.request(operator, "POST", "/v1/updates");
  expect(none.status).toBe(409);
  expect((none.json as Record<string, unknown>).code).toBe("update_not_available");
  publish(manifestOf());
  await runUpdateCheck(harness.deps);
  await writeHost({ database: "external" });
  const refused = await harness.request(operator, "POST", "/v1/updates");
  expect(refused.status).toBe(409);
  expect(refused.json as Record<string, unknown>).toMatchObject({
    code: "panel_update_unavailable",
    reason: "external_database",
  });
});

test("each reason shows in its case and with its precedence", async () => {
  const reason = async () => (await readUpdates(harness.deps)).panel.reason;
  publish(manifestOf({ minimumVersion: "1.3.0", postgresMajor: 17 }));
  await runUpdateCheck(harness.deps);
  expect(await reason()).toBe("no_host_unit");
  await writeHost();
  expect(await reason()).toBe("postgres_major_changed");
  harness.clock.advance(49 * 3_600_000);
  expect(await reason()).toBe("no_host_unit");
  await writeHost({ database: "external" });
  expect(await reason()).toBe("external_database");
  await writeHost({ database: "external", ha: true });
  expect(await reason()).toBe("ha");
  await setSetting("updates.enabled", false);
  expect(await reason()).toBe("disabled");
  harness.deps.updates = { ...harness.deps.updates, origin: { updatesUrl: null, repository: REPOSITORY } };
  expect(await reason()).toBe("not_configured");
  await setSetting("instance.profile", "cloud");
  expect(await reason()).toBe("cloud");
  await harness.db.delete(instanceSettings).where(eq(instanceSettings.key, "instance.profile"));
  await setSetting("updates.enabled", true);
  harness.deps.updates = { ...harness.deps.updates, origin: { updatesUrl: UPDATES_URL, repository: REPOSITORY } };
  publish(manifestOf({ version: "1.5.0", minimumVersion: "1.3.0" }));
  await forgetCheck();
  await runUpdateCheck(harness.deps);
  await writeHost();
  expect(await reason()).toBe("below_minimum_version");
  expect((await readUpdates(harness.deps)).minimumUpdateCommand).toBe("sudo marquekey-admin update --version 1.3.0");
  const updates = await readUpdates(harness.deps);
  expect(updates.panel.available).toBe(false);
  expect(updates.available?.priority).toBe("standard");
});

test("a request that cannot be written closes the row with request_write_failed and answers 503", async () => {
  await readyToUpdate();
  await rm(join(directory, "requests"), { recursive: true });
  const response = await harness.request(operator, "POST", "/v1/updates");
  expect(response.status).toBe(503);
  expect((response.json as Record<string, unknown>).code).toBe("request_write_failed");
  const [row] = await harness.db.select().from(instanceUpdates);
  expect(row).toMatchObject({ status: "failed", failureCode: "request_write_failed" });
  expect((await noticesOf("update.failed")).length).toBeGreaterThan(0);
});

test("a console update running in status.json makes the request 409", async () => {
  await readyToUpdate();
  await writeStatus("status.json", { consoleKey: harness.clock.now().toISOString(), source: "console" });
  const response = await harness.request(operator, "POST", "/v1/updates");
  expect(response.status).toBe(409);
  expect((response.json as Record<string, unknown>).code).toBe("update_in_progress");
});

async function requested() {
  await readyToUpdate();
  const response = await harness.request(operator, "POST", "/v1/updates");
  expect(response.status).toBe(202);
  return (response.json as Record<string, unknown>).id as string;
}

test("host_unreachable closes a request nobody took, and a lost one, but not one the host is running", async () => {
  const unclaimed = await requested();
  harness.clock.advance(11 * 60_000);
  await syncUpdateStatus(harness.deps);
  expect(await harness.db.select().from(instanceUpdates)).toMatchObject([
    { id: unclaimed, status: "failed", failureCode: "host_unreachable", failureMessage: null },
  ]);
  expect(await readdir(join(directory, "requests"))).toEqual([]);

  const lost = await requested();
  await rm(join(directory, "requests", `${lost}.req`));
  harness.clock.advance(11 * 60_000);
  await syncUpdateStatus(harness.deps);
  const [lostRow] = await harness.db.select().from(instanceUpdates).where(eq(instanceUpdates.id, lost));
  expect(lostRow).toMatchObject({ status: "failed", failureCode: "host_unreachable" });

  const taken = await requested();
  await rm(join(directory, "requests", `${taken}.req`));
  await writeStatus("status.json", { updateId: taken, step: "pulling" });
  harness.clock.advance(11 * 60_000);
  await syncUpdateStatus(harness.deps);
  const [takenRow] = await harness.db.select().from(instanceUpdates).where(eq(instanceUpdates.id, taken));
  expect(takenRow).toMatchObject({ status: "running", step: "pulling" });
});

test("the marker of a claim waiting for the lock keeps the row, and its interrupted end closes it", async () => {
  const id = await requested();
  await rm(join(directory, "requests", `${id}.req`));
  await writeStatus(`${id}.json`, { updateId: id });
  harness.clock.advance(11 * 60_000);
  await syncUpdateStatus(harness.deps);
  expect((await readUpdates(harness.deps)).current).toMatchObject({ id, status: "running" });
  harness.clock.advance(1000);
  await writeStatus(`${id}.json`, { updateId: id, status: "failed", failureCode: "interrupted" });
  await syncUpdateStatus(harness.deps);
  expect((await readUpdates(harness.deps)).current).toMatchObject({ id, status: "failed", failureCode: "interrupted" });
});

test("status.json moves the row forward only, stuck shows when it stops, and the row closes with its result", async () => {
  const id = await requested();
  await writeStatus("status.json", { updateId: id, step: "migrating" });
  await syncUpdateStatus(harness.deps);
  const older = new Date(harness.clock.now().getTime() - 10_000).toISOString();
  await writeStatus("status.json", { updateId: id, step: "pulling", updatedAt: older });
  await syncUpdateStatus(harness.deps);
  expect((await readUpdates(harness.deps)).current).toMatchObject({ step: "migrating", stuck: false });
  harness.clock.advance(36 * 60_000);
  expect((await readUpdates(harness.deps)).current?.stuck).toBe(true);
  await writeStatus("status.json", {
    updateId: id,
    status: "succeeded",
    step: "started",
    warnings: ["offsite_backup_failed"],
  });
  await syncUpdateStatus(harness.deps);
  expect((await readUpdates(harness.deps)).current).toMatchObject({
    status: "succeeded",
    warnings: ["offsite_backup_failed"],
    stuck: false,
  });
  expect((await noticesOf("update.succeeded")).length).toBeGreaterThan(0);
});

test("after rollback_failed, the status.json read when the server starts closes the row", async () => {
  const id = await requested();
  await writeStatus("status.json", {
    updateId: id,
    status: "failed",
    step: "rolling_back",
    failureCode: "rollback_failed",
    failureMessage: "Run marquekey-admin update --resume on the server",
  });
  await syncUpdateStatus(harness.deps);
  expect((await readUpdates(harness.deps)).current).toMatchObject({ status: "failed", failureCode: "rollback_failed" });
  expect(await noticesOf("update.failed")).toContainEqual({
    type: "update.failed",
    data: { version: "1.4.0", status: "failed", failureCode: "rollback_failed" },
  });
});

test("a console update shows as its own row by its consoleKey, and the history lists every row", async () => {
  const consoleKey = harness.clock.now().toISOString();
  await writeStatus("status.json", { consoleKey, source: "console", step: "backing_up" });
  await syncUpdateStatus(harness.deps);
  harness.clock.advance(1000);
  await writeStatus("status.json", {
    consoleKey,
    source: "console",
    status: "rolled_back",
    failureCode: "migration_failed",
  });
  await syncUpdateStatus(harness.deps);
  const rows = await harness.db.select().from(instanceUpdates);
  expect(rows).toMatchObject([{ source: "console", consoleKey, status: "rolled_back" }]);
  const history = await harness.request(operator, "GET", "/v1/updates/history");
  expect((history.json as Record<string, unknown>).data).toHaveLength(1);
});

test("a .tmp left by a cut is removed after the pickup timeout", async () => {
  const path = join(directory, "requests", "iupd_01AAAAAAAAAAAAAAAAAAAAAAAA.tmp");
  await writeFile(path, "schema=1\n");
  const past = new Date(harness.clock.now().getTime() - 20 * 60_000);
  await utimes(path, past, past);
  await syncUpdateStatus(harness.deps);
  expect(await readdir(join(directory, "requests"))).toEqual([]);
});

test("instance-update finish closes the row from the status it reads on stdin, and backup mark-restored takes the iupd_ marker", async () => {
  const id = await requested();
  const out: string[] = [];
  const err: string[] = [];
  const status = {
    schema: 1,
    updateId: id,
    consoleKey: null,
    source: "panel",
    fromVersion: INSTALLED,
    toVersion: "1.4.0",
    status: "rolled_back",
    step: "rolling_back",
    failureCode: "migration_failed",
    failureMessage: "relation x already exists",
    warnings: [],
    startedAt: harness.clock.now().toISOString(),
    updatedAt: harness.clock.now().toISOString(),
  };
  const io = (stdin: string): AdminIo => ({
    out: (line) => out.push(line),
    err: (line) => err.push(line),
    stdin: async () => stdin,
  });
  const commands = await discoverAdminCommands();
  expect(await runCommand(harness.deps, ["instance-update", "finish"], io(JSON.stringify(status)), commands)).toBe(0);
  expect(out).toEqual([`${id} rolled_back`]);
  expect(await runCommand(harness.deps, ["instance-update", "finish"], io("{}"), commands)).toBe(1);
  const marked = await runCommand(
    harness.deps,
    ["backup", "mark-restored", id, harness.clock.now().toISOString()],
    io(""),
    commands,
  );
  expect(marked).toBe(0);
  expect(out.at(-1)).toEndWith(id);
});

test("a manual rollback records the period it lost, from the start of the undone update to the rollback", async () => {
  const undoneKey = harness.clock.now().toISOString();
  await writeStatus("status.json", {
    consoleKey: undoneKey,
    source: "console",
    fromVersion: "1.1.0",
    toVersion: INSTALLED,
  });
  await syncUpdateStatus(harness.deps);
  harness.clock.advance(3_600_000);
  const rollbackKey = harness.clock.now().toISOString();
  await writeStatus("status.json", {
    consoleKey: undoneKey,
    source: "console",
    fromVersion: "1.1.0",
    toVersion: INSTALLED,
    status: "succeeded",
    step: "started",
    updatedAt: rollbackKey,
  });
  await syncUpdateStatus(harness.deps);
  harness.clock.advance(1000);
  await writeStatus("status.json", {
    consoleKey: rollbackKey,
    source: "rollback",
    fromVersion: INSTALLED,
    toVersion: "1.1.0",
    startedAt: rollbackKey,
    status: "succeeded",
    step: "started",
  });
  await syncUpdateStatus(harness.deps);
  expect(await noticesOf("update.succeeded")).toContainEqual({
    type: "update.succeeded",
    data: { version: "1.1.0", warnings: [], lostFrom: undoneKey, lostUntil: rollbackKey },
  });
});

test("the origin of the updates comes from the file the release bakes into the image, never from the environment", async () => {
  const folder = await mkdtemp(join(tmpdir(), "marquekey-origin-"));
  directories.push(folder);
  const file = new URL(`file://${join(folder, "release-origin.json")}`);
  expect(readReleaseOrigin(file)).toEqual({ updatesUrl: null, repository: null });
  await writeFile(file, JSON.stringify({ updatesUrl: UPDATES_URL, releaseRepository: REPOSITORY }));
  expect(readReleaseOrigin(file)).toEqual({ updatesUrl: UPDATES_URL, repository: REPOSITORY });
  await writeFile(file, JSON.stringify({ updatesUrl: "", releaseRepository: "" }));
  expect(readReleaseOrigin(file)).toEqual({ updatesUrl: null, repository: null });
  await writeFile(file, JSON.stringify({ updatesUrl: "http://get.example.test", releaseRepository: REPOSITORY }));
  expect(() => readReleaseOrigin(file)).toThrow();
  const config = await readFile(new URL("../infra/config.ts", import.meta.url), "utf8");
  expect(config).not.toContain("UPDATES_URL");
  expect(config).not.toContain("RELEASE_REPOSITORY");
  const dockerfile = await readFile(new URL("../../Dockerfile", import.meta.url), "utf8");
  expect(dockerfile).toContain("/app/apps/api/release-origin.json");
  expect(dockerfile).not.toMatch(/ENV[^\n]*(UPDATES_URL|RELEASE_REPOSITORY)/);
});

test("after the start, the status loop reads status.json only while a row is open, and keeps host.json fresh", async () => {
  await writeHost();
  const consoleKey = harness.clock.now().toISOString();
  await writeStatus("status.json", { consoleKey, source: "console", status: "succeeded", step: "started" });
  harness.clock.advance(3_600_000);
  await writeFile(
    join(directory, "status", "host.json"),
    JSON.stringify({
      schema: 1,
      unit: "marquekey-update",
      version: INSTALLED,
      database: "own",
      ha: false,
      seenAt: harness.clock.now().toISOString(),
    }),
  );
  await syncUpdateStatus(harness.deps, { onlyWhenOpen: true });
  const [state] = await harness.db.select().from(instanceUpdateState);
  expect(state?.hostUnit).toMatchObject({ seenAt: harness.clock.now().toISOString() });
  expect(await harness.db.select().from(instanceUpdates)).toEqual([]);
  expect((await readUpdates(harness.deps)).panel.reason).not.toBe("no_host_unit");
  await syncUpdateStatus(harness.deps);
  expect(await harness.db.select().from(instanceUpdates)).toMatchObject([{ consoleKey, status: "succeeded" }]);
});

test("a console update running in status.json shows as a row without an open one, and becomes stuck when it stops", async () => {
  await writeHost();
  const consoleKey = harness.clock.now().toISOString();
  await writeStatus("status.json", { consoleKey, source: "console" });
  await syncUpdateStatus(harness.deps, { onlyWhenOpen: true });
  expect((await readUpdates(harness.deps)).current).toMatchObject({
    source: "console",
    status: "running",
    stuck: false,
  });
  harness.clock.advance(36 * 60_000);
  await syncUpdateStatus(harness.deps, { onlyWhenOpen: true });
  const updates = await readUpdates(harness.deps);
  expect(updates.current).toMatchObject({ status: "running", stuck: true });
  expect(updates.resumeCommand).toBe("sudo marquekey-admin update --resume");
});
