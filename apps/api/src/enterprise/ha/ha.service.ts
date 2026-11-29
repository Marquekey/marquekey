import { hostname } from "node:os";
import { type HaNodeRole, haNodes } from "@marquekey/db/enterprise/ha";
import { defineMessage } from "@marquekey/i18n";
import { newId } from "@marquekey/platform/ids";
import { and, asc, lt, ne, sql } from "drizzle-orm";
import { assertCapabilityEnabled } from "../../capabilities/capabilities.service.ts";
import type { BaseDeps, Deps } from "../../infra/context.ts";
import { nextCronRun } from "../../infra/cron.ts";
import { AppError, failureOf } from "../../infra/errors.ts";
import { keyEncryptionKeyOpensData, keyEncryptionKeysOf } from "../../infra/kek-rotation.ts";
import { instanceSetting } from "../../infra/settings.ts";
import { backupSummary } from "../../instance-backups/instance-backups.service.ts";

export const NODE_HEARTBEAT_MS = 15_000;
const REQUIRED_API_NODES = 2;
const REQUIRED_WORKER_NODES = 1;

export interface OwnNode {
  id: string;
  hostname: string;
  version: string;
  roles: HaNodeRole[];
}

export async function recordNodeHeartbeat(deps: Pick<BaseDeps, "db">, node: OwnNode) {
  const forgetSeconds = await instanceSetting(deps.db, "ha.nodeForgetSeconds");
  await deps.db
    .insert(haNodes)
    .values({ ...node, startedAt: sql`now()`, lastSeenAt: sql`now()` })
    .onConflictDoUpdate({ target: haNodes.id, set: { version: node.version, lastSeenAt: sql`now()` } });
  await deps.db
    .delete(haNodes)
    .where(and(ne(haNodes.id, node.id), lt(haNodes.lastSeenAt, sql`now() - make_interval(secs => ${forgetSeconds})`)));
}

export async function startNodeHeartbeat(deps: Pick<BaseDeps, "db" | "config" | "log" | "now">, roles: HaNodeRole[]) {
  const node: OwnNode = {
    id: newId("node_", deps.now()),
    hostname: hostname(),
    version: deps.config.MARQUEKEY_VERSION,
    roles,
  };
  const beat = () =>
    recordNodeHeartbeat(deps, node).catch((error: unknown) => deps.log("ha.heartbeat_failed", failureOf(error)));
  await beat();
  const timer = setInterval(beat, NODE_HEARTBEAT_MS);
  timer.unref();
  return { stop: () => clearInterval(timer) };
}

export async function listNodes(deps: Pick<BaseDeps, "db">) {
  const staleSeconds = await instanceSetting(deps.db, "ha.nodeStaleSeconds");
  const rows = await deps.db
    .select({
      id: haNodes.id,
      hostname: haNodes.hostname,
      version: haNodes.version,
      roles: haNodes.roles,
      startedAt: haNodes.startedAt,
      lastSeenAt: haNodes.lastSeenAt,
      isStale: sql<boolean>`${haNodes.lastSeenAt} < now() - make_interval(secs => ${staleSeconds})`,
    })
    .from(haNodes)
    .orderBy(asc(haNodes.hostname), asc(haNodes.id));
  return {
    data: rows.map((row) => ({
      ...row,
      startedAt: row.startedAt.toISOString(),
      lastSeenAt: row.lastSeenAt.toISOString(),
    })),
  };
}

async function databaseAcceptsWrites(deps: Pick<BaseDeps, "db">) {
  const [state] = await deps.db.execute<{ writable: boolean }>(
    sql`select current_setting('transaction_read_only') = 'off' as writable`,
  );
  return state?.writable === true;
}

async function backupsAreCurrent(deps: Pick<Deps, "db" | "now">) {
  const { lastBackupAt, schedule, isBackingUp } = await backupSummary(deps);
  if (lastBackupAt === null) {
    return { lastBackupAt, areBackupsCurrent: isBackingUp };
  }
  const nextRun = nextCronRun(schedule, "UTC", new Date(lastBackupAt));
  return { lastBackupAt, areBackupsCurrent: isBackingUp || nextRun === null || nextRun > deps.now() };
}

export async function checkHighAvailability(deps: Pick<Deps, "db" | "now">) {
  const live = (await listNodes(deps)).data.filter((node) => !node.isStale);
  const liveApiNodes = live.filter((node) => node.roles.includes("api")).length;
  const liveWorkerNodes = live.filter((node) => node.roles.includes("worker")).length;
  const isDatabaseWritable = await databaseAcceptsWrites(deps);
  const backups = await backupsAreCurrent(deps);
  return {
    isHealthy:
      liveApiNodes >= REQUIRED_API_NODES &&
      liveWorkerNodes >= REQUIRED_WORKER_NODES &&
      isDatabaseWritable &&
      backups.areBackupsCurrent,
    liveApiNodes,
    requiredApiNodes: REQUIRED_API_NODES,
    liveWorkerNodes,
    requiredWorkerNodes: REQUIRED_WORKER_NODES,
    isDatabaseWritable,
    ...backups,
  };
}

export async function prepareNodeJoin(deps: Deps) {
  await assertCapabilityEnabled(deps, "instance.ha", null);
  if (!(await databaseAcceptsWrites(deps))) {
    throw new AppError("service_unavailable", defineMessage("the database of DATABASE_URL does not accept writes"));
  }
  if (!(await keyEncryptionKeyOpensData(deps.db, keyEncryptionKeysOf(deps.config)))) {
    throw new AppError(
      "service_unavailable",
      defineMessage("MARQUEKEY_KEK opens no data key of this instance; copy the .env of a running node"),
    );
  }
  const live = (await listNodes(deps)).data.filter((node) => !node.isStale);
  return {
    liveNodes: live.length,
    otherVersions: [...new Set(live.map((node) => node.version))].filter(
      (version) => version !== deps.config.MARQUEKEY_VERSION,
    ),
  };
}
