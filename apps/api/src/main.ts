import { createDb } from "@marquekey/db";
import { API_ROLE, WORKER_ROLE } from "@marquekey/db/rls";
import type { Context } from "hono";
import { createApp } from "./app.ts";
import { createEdgeApp } from "./certificates/certificates.edge.ts";
import { startNodeHeartbeat } from "./enterprise/ha/ha.service.ts";
import { loadConfig } from "./infra/config.ts";
import { ownerUrl, prepareDatabase, runtimeLogin } from "./infra/db.ts";
import { createDeps } from "./infra/deps.ts";
import { reportUnopenedDataKeys } from "./infra/kek-rotation.ts";
import { instanceSetting } from "./infra/settings.ts";
import { startWorker } from "./infra/worker.ts";
import { reportRestorePause } from "./instance-backups/instance-backups.restore.ts";

export const SERVER_ROLES = ["all", "api", "worker"] as const;
export type ServerRole = (typeof SERVER_ROLES)[number];

export function parseRole(args: readonly string[]): ServerRole | null {
  const [role, ...rest] = args;
  if (rest.length > 0) {
    return null;
  }
  return (SERVER_ROLES as readonly string[]).includes(role ?? "") ? (role as ServerRole) : null;
}

export const servesApi = (role: ServerRole) => role !== "worker";
export const runsWorker = (role: ServerRole) => role !== "api";

const OWNER_POOL_SIZE = 2;

export async function bootstrap(role: ServerRole, socketIp?: (c: Context) => string | undefined) {
  const config = loadConfig();
  const { rowLevelSecurity } = await prepareDatabase(config);
  const { db, listen, close } = createDb(config.DATABASE_URL, rowLevelSecurity ? { role: API_ROLE } : {});
  const ownerPool =
    runsWorker(role) && runtimeLogin(config) !== null ? createDb(ownerUrl(config), { max: OWNER_POOL_SIZE }) : null;
  const owner = ownerPool ? { owner: ownerPool.db } : {};
  const deps = createDeps(config, db, { socketIp, listen, rowLevelSecurity });
  const workerPool = rowLevelSecurity && runsWorker(role) ? createDb(config.DATABASE_URL, { role: WORKER_ROLE }) : null;
  const workerDeps = workerPool
    ? createDeps(config, workerPool.db, { listen: workerPool.listen, ...owner })
    : { ...deps, ...owner };
  await reportRestorePause(workerDeps);
  await reportUnopenedDataKeys(workerDeps);
  const worker = runsWorker(role) ? await startWorker({ all: workerDeps, each: { ...deps, ...owner } }) : null;
  const heartbeat = await startNodeHeartbeat(deps, [
    ...(servesApi(role) ? (["api"] as const) : []),
    ...(runsWorker(role) ? (["worker"] as const) : []),
  ]);
  return {
    app: servesApi(role) ? createApp(deps) : null,
    edgeApp: servesApi(role) && config.MARQUEKEY_INTERNAL_PORT !== undefined ? createEdgeApp(deps) : null,
    config,
    log: deps.log,
    trustedProxyHops: await instanceSetting(db, "security.trustedProxyHops"),
    async close() {
      heartbeat.stop();
      await worker?.stop();
      await workerPool?.close();
      await ownerPool?.close();
      await close();
    },
  };
}
