import { expect, test } from "bun:test";
import { haNodes } from "@marquekey/db/enterprise/ha";
import { instanceBackups, instanceRecoveryKeys } from "@marquekey/db/instance-backups";
import { instanceSettings } from "@marquekey/db/settings";
import { fixtureId, seededRandom } from "@marquekey/db/testing/fixtures";
import { fixtureHash, fixtureSealed } from "@marquekey/db/testing/values";
import { eq, sql } from "drizzle-orm";
import { AUTHZ_MATRIX } from "../../infra/authz.registry.ts";
import type { Deps } from "../../infra/context.ts";
import { ROUTE_MODULES } from "../../infra/routes.registry.ts";
import { type TestPrincipal, useHarness } from "../../infra/testing.ts";
import { startMarquekeyIssuer } from "../../license/license.test-lab.ts";
import { commands } from "./ha.admin.ts";
import {
  checkHighAvailability,
  type OwnNode,
  prepareNodeJoin,
  recordNodeHeartbeat,
  startNodeHeartbeat,
} from "./ha.service.ts";

const harness = useHarness("ha");
const random = seededRandom("ha");
const operator: TestPrincipal = {
  vendorId: fixtureId(random, "ven_"),
  mode: "test",
  resellerId: null,
  isOperator: true,
};
const member: TestPrincipal = { vendorId: fixtureId(random, "ven_"), mode: "test", resellerId: null };

const nodeOf = (roles: OwnNode["roles"], version = "1.0.0"): OwnNode => ({
  id: fixtureId(random, "node_"),
  hostname: `host-${roles.join("-")}`,
  version,
  roles,
});

const beat = (node: OwnNode) => recordNodeHeartbeat(harness.deps, node);

async function age(node: OwnNode, seconds: number) {
  await harness.db
    .update(haNodes)
    .set({ lastSeenAt: sql`now() - make_interval(secs => ${seconds})` })
    .where(eq(haNodes.id, node.id));
}

const rowOf = async (node: OwnNode) => (await harness.db.select().from(haNodes).where(eq(haNodes.id, node.id)))[0];

async function cleanNodes() {
  await harness.db.delete(haNodes);
  await harness.db.delete(instanceBackups);
}

async function finishedBackup(finishedAt: Date, status: "ok" | "running" = "ok") {
  const keyId = fixtureId(random, "rck_");
  await harness.db.insert(instanceRecoveryKeys).values({
    id: keyId,
    recipient: `age1pq1${random.bytes(976).toString("hex").replace(/[1b]/g, "q")}`,
    status: "retired",
    manifestKeyEnc: fixtureSealed(random),
  });
  await harness.db.insert(instanceBackups).values({
    id: fixtureId(random, "bkp_"),
    trigger: "manual",
    status,
    instanceRecoveryKeyId: keyId,
    epoch: keyId,
    version: "1.0.0",
    sizeBytes: 1,
    manifestSha256: fixtureHash(random),
    queuedAt: finishedAt,
    finishedAt: status === "ok" ? finishedAt : null,
  });
}

test("a heartbeat registers the node once and keeps its start", async () => {
  await cleanNodes();
  const node = nodeOf(["api", "worker"]);
  await beat(node);
  const first = await rowOf(node);
  expect(first).toMatchObject({ hostname: node.hostname, version: "1.0.0", roles: ["api", "worker"] });
  await age(node, 30);
  await beat({ ...node, version: "1.0.1" });
  const second = await rowOf(node);
  expect(second?.startedAt).toEqual(first?.startedAt as Date);
  expect(second?.version).toBe("1.0.1");
  expect(second?.lastSeenAt.getTime()).toBeGreaterThan(Date.now() - 10_000);
  expect(await harness.db.$count(haNodes)).toBe(1);
});

test("a node without a heartbeat for ha.nodeStaleSeconds is stale, and a new heartbeat brings it back", async () => {
  await cleanNodes();
  const quiet = nodeOf(["api"]);
  const live = nodeOf(["worker"]);
  await beat(quiet);
  await beat(live);
  await age(quiet, 59);
  const stale = async () => {
    const response = await harness.request(operator, "GET", "/v1/instance-admin/nodes");
    expect(response.status).toBe(200);
    const { data } = response.json as { data: { id: string; isStale: boolean }[] };
    return Object.fromEntries(data.map((node) => [node.id, node.isStale]));
  };
  expect(await stale()).toEqual({ [quiet.id]: false, [live.id]: false });
  await age(quiet, 61);
  expect(await stale()).toEqual({ [quiet.id]: true, [live.id]: false });
  await harness.db
    .insert(instanceSettings)
    .values({ key: "ha.nodeStaleSeconds", value: 600, updatedAt: harness.clock.now() })
    .onConflictDoUpdate({ target: instanceSettings.key, set: { value: 600 } });
  expect(await stale()).toEqual({ [quiet.id]: false, [live.id]: false });
  await harness.db.delete(instanceSettings).where(eq(instanceSettings.key, "ha.nodeStaleSeconds"));
  await age(quiet, 61);
  await beat(quiet);
  expect(await stale()).toEqual({ [quiet.id]: false, [live.id]: false });
});

test("a heartbeat forgets the nodes gone for ha.nodeForgetSeconds", async () => {
  await cleanNodes();
  const gone = nodeOf(["api"]);
  const late = nodeOf(["api"]);
  const self = nodeOf(["worker"]);
  await beat(gone);
  await beat(late);
  await age(gone, 86_401);
  await age(late, 86_399);
  await beat(self);
  expect(await rowOf(gone)).toBeUndefined();
  expect(await rowOf(late)).toBeDefined();
  await age(self, 86_401);
  await beat(self);
  expect(await rowOf(self)).toBeDefined();
});

test("the heartbeat of a process registers it at once and survives a failure of the database", async () => {
  await cleanNodes();
  const started = await startNodeHeartbeat(harness.deps, ["api"]);
  started.stop();
  const [row] = await harness.db.select().from(haNodes);
  expect(row?.roles).toEqual(["api"]);
  expect(row?.id).toStartWith("node_");
  const lines: string[] = [];
  const broken = {
    ...harness.deps,
    db: new Proxy(harness.db, {
      get: () => () => {
        throw Object.assign(new Error("down"), { code: "CONNECTION_CLOSED" });
      },
    }),
    log: (event: string) => {
      lines.push(event);
    },
  };
  const failing = await startNodeHeartbeat(broken, ["worker"]);
  failing.stop();
  expect(lines).toEqual(["ha.heartbeat_failed"]);
});

test("the check needs two api nodes, one worker, a writable database and a current backup", async () => {
  await cleanNodes();
  const now = harness.clock.now();
  const check = () => checkHighAvailability(harness.deps);
  expect(await check()).toMatchObject({
    isHealthy: false,
    liveApiNodes: 0,
    liveWorkerNodes: 0,
    isDatabaseWritable: true,
    areBackupsCurrent: false,
    lastBackupAt: null,
  });
  const first = nodeOf(["api", "worker"]);
  const second = nodeOf(["api"]);
  await beat(first);
  await beat(second);
  expect(await check()).toMatchObject({ isHealthy: false, liveApiNodes: 2, liveWorkerNodes: 1 });
  await finishedBackup(new Date(now.getTime() - 3 * 86_400_000));
  expect(await check()).toMatchObject({ isHealthy: false, areBackupsCurrent: false });
  await finishedBackup(new Date(now.getTime() - 60_000));
  expect(await check()).toMatchObject({ isHealthy: true, areBackupsCurrent: true });
  await age(second, 61);
  expect(await check()).toMatchObject({ isHealthy: false, liveApiNodes: 1 });
});

test("with no finished backup, one in progress counts as current", async () => {
  await cleanNodes();
  await beat(nodeOf(["api", "worker"]));
  await beat(nodeOf(["api"]));
  await finishedBackup(harness.clock.now(), "running");
  expect(await checkHighAvailability(harness.deps)).toMatchObject({
    isHealthy: true,
    areBackupsCurrent: true,
    lastBackupAt: null,
  });
});

test("the nodes and the check are for the operator of the instance", async () => {
  for (const path of ["/v1/instance-admin/nodes", "/v1/instance-admin/ha/check"]) {
    expect((await harness.request(member, "GET", path)).status).toBe(403);
    expect((await harness.request(operator, "GET", path)).status).toBe(200);
  }
});

test("without instance.ha the panel, the check and ha join answer 403 and the heartbeats go on", async () => {
  await cleanNodes();
  const issuer = await startMarquekeyIssuer(harness.clock.now);
  try {
    const locked: Deps = { ...harness.deps, marquekeyPublicKeys: [issuer.publicKey] };
    const app = await harness.withRoutes(ROUTE_MODULES, AUTHZ_MATRIX, locked);
    for (const path of ["/v1/instance-admin/nodes", "/v1/instance-admin/ha/check"]) {
      const response = await app.request(operator, "GET", path);
      expect(response.status, path).toBe(403);
      expect(response.json).toMatchObject({ code: "feature_not_licensed", capability: "instance.ha" });
    }
    await expect(prepareNodeJoin(locked)).rejects.toMatchObject({ code: "feature_not_licensed" });
    const node = nodeOf(["api"]);
    await recordNodeHeartbeat(locked, node);
    expect(await rowOf(node)).toBeDefined();
  } finally {
    await issuer.close();
  }
});

test("ha join says how many nodes are live and warns about another version", async () => {
  await cleanNodes();
  await beat(nodeOf(["api"], harness.deps.config.MARQUEKEY_VERSION));
  await beat(nodeOf(["api"], "9.9.9"));
  const out: string[] = [];
  const err: string[] = [];
  const [join] = commands;
  await join?.run(harness.deps as never, ["ha", "join"], {
    out: (line) => out.push(line),
    err: (line) => err.push(line),
    stdin: () => Promise.resolve(""),
  });
  expect(out).toEqual(["this node can join the 2 live nodes of the instance"]);
  expect(err).toEqual(["other nodes run 9.9.9; update every node to the same version"]);
});
