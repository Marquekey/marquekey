import { instanceBackupCopies, instanceBackups, instanceRecoveryKeys } from "@marquekey/db/instance-backups";
import { storageDestinations } from "@marquekey/db/storage-destinations";
import { desc, eq, inArray } from "drizzle-orm";
import type { Deps, Session } from "../infra/context.ts";
import { nextCronRun } from "../infra/cron.ts";
import { notFound } from "../infra/errors.ts";
import { chunksOf } from "../infra/files.ts";
import { afterPosition, type Keyset, orderOf, type PageRequest, pageWindow, toPage } from "../infra/pagination.ts";
import { readSettings } from "../infra/settings.ts";
import { recoveryKeyFingerprint } from "./instance-backups.age.ts";
import { backupDestinationIds } from "./instance-backups.destinations.ts";
import { activeRecoveryKey } from "./instance-backups.keys.ts";
import { MANIFEST_FILE } from "./instance-backups.manifest.ts";
import { archivePath, queueBackup } from "./instance-backups.run.ts";
import { entryStream, listTar } from "./instance-backups.tar.ts";

type BackupRow = typeof instanceBackups.$inferSelect;

async function views(deps: Pick<Deps, "db">, rows: BackupRow[]) {
  const ids = rows.map((row) => row.id);
  const copies =
    ids.length === 0
      ? []
      : await deps.db
          .select({ copy: instanceBackupCopies, name: storageDestinations.name })
          .from(instanceBackupCopies)
          .leftJoin(storageDestinations, eq(storageDestinations.id, instanceBackupCopies.storageDestinationId))
          .where(inArray(instanceBackupCopies.instanceBackupId, ids));
  const keys = await deps.db
    .select({
      id: instanceRecoveryKeys.id,
      recipient: instanceRecoveryKeys.recipient,
      status: instanceRecoveryKeys.status,
    })
    .from(instanceRecoveryKeys);
  return rows.map((row) => {
    const key = keys.find((entry) => entry.id === row.instanceRecoveryKeyId);
    return {
      id: row.id,
      trigger: row.trigger,
      status: row.status,
      warning: row.warning,
      version: row.version,
      recoveryKeyFingerprint: key ? recoveryKeyFingerprint(key.recipient) : null,
      isFromRetiredKey: key?.status === "retired",
      sizeBytes: row.sizeBytes,
      hasLocalCopy: row.hasLocalCopy,
      failureCode: row.failureCode,
      failureMessage: row.failureMessage,
      queuedAt: row.queuedAt.toISOString(),
      startedAt: row.startedAt?.toISOString() ?? null,
      finishedAt: row.finishedAt?.toISOString() ?? null,
      copies: copies
        .filter((entry) => entry.copy.instanceBackupId === row.id)
        .map(({ copy, name }) => ({
          destinationId: copy.storageDestinationId,
          destinationName: name,
          status: copy.status,
          attempts: copy.attempts,
          failureMessage: copy.failureMessage,
          finishedAt: copy.finishedAt?.toISOString() ?? null,
        })),
    };
  });
}

const BACKUPS_ORDER: Keyset = { sort: instanceBackups.queuedAt, id: instanceBackups.id, direction: "desc" };

export async function listBackups(deps: Pick<Deps, "db" | "now">, request: PageRequest) {
  const window = await pageWindow(deps.db, request, "bkp_");
  const rows = await deps.db
    .select()
    .from(instanceBackups)
    .where(afterPosition(window, BACKUPS_ORDER))
    .orderBy(...orderOf(BACKUPS_ORDER))
    .limit(window.limit + 1);
  const page = toPage(
    rows,
    window,
    (row) => ({ key: row.queuedAt, id: row.id }),
    (row) => row,
  );
  return { data: await views(deps, page.data), nextCursor: page.nextCursor };
}

export async function backupSummary(deps: Pick<Deps, "db" | "now">) {
  const settings = await readSettings(deps.db, ["backups.schedule", "backups.retentionCount"]);
  const key = await activeRecoveryKey(deps.db);
  const [lastOk] = await deps.db
    .select({ finishedAt: instanceBackups.finishedAt })
    .from(instanceBackups)
    .where(inArray(instanceBackups.status, ["ok", "expired"]))
    .orderBy(desc(instanceBackups.finishedAt))
    .limit(1);
  const [active] = await deps.db
    .select({ id: instanceBackups.id })
    .from(instanceBackups)
    .where(inArray(instanceBackups.status, ["queued", "running"]))
    .limit(1);
  return {
    hasRecoveryKey: key !== null,
    isBackingUp: active !== undefined,
    schedule: settings["backups.schedule"],
    retentionCount: settings["backups.retentionCount"],
    nextRunAt: key ? (nextCronRun(settings["backups.schedule"], "UTC", deps.now())?.toISOString() ?? null) : null,
    lastBackupAt: lastOk?.finishedAt?.toISOString() ?? null,
    destinationIds: await backupDestinationIds(deps.db),
  };
}

export async function requestBackup(deps: Deps, session: Session) {
  const row = await queueBackup(deps, "manual", { type: "user", id: session.userId });
  const [view] = await views(deps, [row]);
  return view;
}

export async function readBackupManifest(deps: Pick<Deps, "db" | "backups">, id: string) {
  const [row] = await deps.db.select().from(instanceBackups).where(eq(instanceBackups.id, id));
  if (!row?.hasLocalCopy || row.status !== "ok") {
    throw notFound("route");
  }
  const path = archivePath(deps, id);
  const entry = (await listTar(path).catch(() => [])).find((item) => item.name === MANIFEST_FILE);
  if (!entry) {
    throw notFound("route");
  }
  const chunks: Uint8Array[] = [];
  for await (const chunk of chunksOf(entryStream(path, entry))) {
    chunks.push(chunk);
  }
  return { id, manifest: Buffer.concat(chunks).toString("utf8") };
}
