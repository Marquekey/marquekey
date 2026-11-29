import { stat, unlink } from "node:fs/promises";
import { join } from "node:path";
import {
  instanceBackupCopies,
  instanceBackupDestinations,
  instanceBackups,
  instanceRestores,
} from "@marquekey/db/instance-backups";
import { defineMessage } from "@marquekey/i18n";
import { newId } from "@marquekey/platform/ids";
import { addMinutes, daysBefore, SECONDS } from "@marquekey/platform/time";
import { and, asc, desc, eq, gte, inArray, isNull, lt, lte, ne, or } from "drizzle-orm";
import { recordInstanceEvent } from "../audit/audit.service.ts";
import type { Actor, Deps, Tx } from "../infra/context.ts";
import { previousCronRuns } from "../infra/cron.ts";
import type { Executor } from "../infra/crypto.ts";
import { ownerUrl } from "../infra/db.ts";
import { AppError, isUniqueViolation, MESSAGE_LIMIT, messageOf } from "../infra/errors.ts";
import { instanceSetting, readSettings } from "../infra/settings.ts";
import { openDestination } from "../storage-destinations/storage-destinations.service.ts";
import { archiveName, buildArchive } from "./instance-backups.archive.ts";
import { activeRecoveryKey, openManifestKey } from "./instance-backups.keys.ts";

type BackupRow = typeof instanceBackups.$inferSelect;
type Trigger = BackupRow["trigger"];

const ORIGIN_EPOCH = "origin";

type CopyRow = typeof instanceBackupCopies.$inferSelect;

function copyKey(copy: Pick<CopyRow, "instanceBackupId" | "storageDestinationId">) {
  return and(
    eq(instanceBackupCopies.instanceBackupId, copy.instanceBackupId),
    eq(instanceBackupCopies.storageDestinationId, copy.storageDestinationId),
  );
}

function staleBefore(deps: Pick<Deps, "now">, minutes: number) {
  return new Date(deps.now().getTime() - minutes * SECONDS.minute * 1000);
}

export function archivePath(deps: Pick<Deps, "backups">, backupId: string) {
  return join(deps.backups.directory, archiveName(backupId));
}

async function currentEpoch(db: Executor) {
  const [last] = await db
    .select({ id: instanceRestores.id })
    .from(instanceRestores)
    .orderBy(desc(instanceRestores.restoredAt))
    .limit(1);
  return last?.id ?? ORIGIN_EPOCH;
}

export async function queueBackup(deps: Deps, trigger: Trigger, actor: Actor): Promise<BackupRow> {
  const now = deps.now();
  try {
    return await deps.db.transaction(async (tx: Tx) => {
      const key = await activeRecoveryKey(tx);
      if (!key) {
        throw new AppError(
          "recovery_key_required",
          defineMessage("save a recovery key before backing up the instance"),
        );
      }
      const [row] = await tx
        .insert(instanceBackups)
        .values({
          id: newId("bkp_", now),
          trigger,
          status: "queued",
          instanceRecoveryKeyId: key.id,
          epoch: await currentEpoch(tx),
          version: deps.config.MARQUEKEY_VERSION,
          requestedBy: actor.type === "user" ? actor.id : null,
          queuedAt: now,
        })
        .returning();
      await recordInstanceEvent(tx, actor, "instance_backup.requested", now, { id: row?.id, trigger });
      return row as BackupRow;
    });
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new AppError("backup_in_progress", defineMessage("another backup of the instance is queued or running"));
    }
    throw error;
  }
}

async function claim(deps: Deps, id: string): Promise<BackupRow | null> {
  const [row] = await deps.db
    .update(instanceBackups)
    .set({ status: "running", startedAt: deps.now() })
    .where(and(eq(instanceBackups.id, id), eq(instanceBackups.status, "queued")))
    .returning();
  return row ?? null;
}

async function fail(deps: Deps, backup: BackupRow, code: string, message: string) {
  const now = deps.now();
  await deps.db.transaction(async (tx: Tx) => {
    await tx
      .update(instanceBackups)
      .set({
        status: "failed",
        failureCode: code.slice(0, 64),
        failureMessage: message.slice(0, MESSAGE_LIMIT),
        finishedAt: now,
      })
      .where(eq(instanceBackups.id, backup.id));
    await recordInstanceEvent(tx, { type: "system" }, "instance_backup.failed", now, {
      id: backup.id,
      code,
      message: message.slice(0, MESSAGE_LIMIT),
    });
  });
}

export async function executeBackup(deps: Deps, id: string): Promise<BackupRow> {
  const backup = await claim(deps, id);
  if (!backup) {
    throw new AppError("backup_not_queued", defineMessage("the backup {id} is not queued"), { id });
  }
  const settings = await readSettings(deps.db, ["backups.dumpTimeoutMinutes"]);
  let finished: BackupRow | null;
  try {
    const key = await activeRecoveryKey(deps.db);
    if (!key || key.id !== backup.instanceRecoveryKeyId) {
      throw new AppError("recovery_key_required", defineMessage("the recovery key changed; back up again"));
    }
    const built = await buildArchive({
      backupId: backup.id,
      version: backup.version,
      createdAt: backup.queuedAt,
      recipient: key.recipient,
      manifestKey: await openManifestKey(deps.db, deps, key),
      environment: deps.config.environment,
      databaseUrl: ownerUrl(deps.config),
      directory: deps.backups.directory,
      dumper: deps.backups.dumper,
      dumpTimeoutMs: settings["backups.dumpTimeoutMinutes"] * SECONDS.minute * 1000,
    });
    const now = deps.now();
    const destinations = await deps.db
      .select()
      .from(instanceBackupDestinations)
      .orderBy(asc(instanceBackupDestinations.position));
    finished = await deps.db.transaction(async (tx: Tx) => {
      const [row] = await tx
        .update(instanceBackups)
        .set({
          status: "ok",
          warning: destinations.length === 0 ? "no_external_destination" : null,
          sizeBytes: built.sizeBytes,
          postgresBytes: built.postgresBytes,
          manifestSha256: built.manifestSha256,
          hasLocalCopy: true,
          finishedAt: now,
        })
        .where(and(eq(instanceBackups.id, backup.id), eq(instanceBackups.status, "running")))
        .returning();
      if (!row) {
        return null;
      }
      if (destinations.length > 0) {
        await tx.insert(instanceBackupCopies).values(
          destinations.map((destination) => ({
            instanceBackupId: backup.id,
            storageDestinationId: destination.storageDestinationId,
            prefix: archiveName(backup.id),
            status: "pending" as const,
            nextAttemptAt: now,
          })),
        );
      }
      await recordInstanceEvent(tx, { type: "system" }, "instance_backup.completed", now, {
        id: backup.id,
        sizeBytes: built.sizeBytes,
        destinations: destinations.length,
      });
      return row as BackupRow;
    });
  } catch (error) {
    const code = error instanceof AppError ? error.code : "backup_failed";
    await fail(deps, backup, code, messageOf(error));
    await unlink(archivePath(deps, backup.id)).catch(() => {});
    throw error;
  }
  if (!finished) {
    await unlink(archivePath(deps, backup.id)).catch(() => {});
    const [current] = await deps.db.select().from(instanceBackups).where(eq(instanceBackups.id, backup.id));
    return current as BackupRow;
  }
  await deliverCopies(deps, backup.id);
  return finished;
}

export async function deliverCopies(deps: Deps, backupId?: string) {
  const now = deps.now();
  const settings = await readSettings(deps.db, [
    "backups.copyMaxAttempts",
    "backups.copyRetryMinutes",
    "backups.copyStaleMinutes",
  ]);
  const heartbeatMs = (settings["backups.copyStaleMinutes"] * SECONDS.minute * 1000) / 3;
  const due = await deps.db
    .select()
    .from(instanceBackupCopies)
    .where(
      and(
        eq(instanceBackupCopies.status, "pending"),
        lte(instanceBackupCopies.nextAttemptAt, now),
        ...(backupId ? [eq(instanceBackupCopies.instanceBackupId, backupId)] : []),
      ),
    );
  for (const copy of due) {
    const where = copyKey(copy);
    const [claimed] = await deps.db
      .update(instanceBackupCopies)
      .set({ status: "running", attempts: copy.attempts + 1, heartbeatAt: deps.now() })
      .where(and(where, eq(instanceBackupCopies.status, "pending")))
      .returning();
    if (!claimed) {
      continue;
    }
    const ours = and(
      where,
      eq(instanceBackupCopies.status, "running"),
      eq(instanceBackupCopies.attempts, claimed.attempts),
    );
    const heartbeat = setInterval(() => {
      deps.db
        .update(instanceBackupCopies)
        .set({ heartbeatAt: deps.now() })
        .where(ours)
        .catch((error: unknown) => deps.log("backups.copy_heartbeat_failed", { error: String(error) }));
    }, heartbeatMs);
    try {
      const store = await openDestination(deps, deps.db, copy.storageDestinationId);
      await store.put(copy.prefix, archivePath(deps, copy.instanceBackupId));
      await deps.db
        .update(instanceBackupCopies)
        .set({ status: "ok", failureCode: null, failureMessage: null, finishedAt: deps.now(), nextAttemptAt: null })
        .where(ours);
    } catch (error) {
      const isLast = claimed.attempts >= settings["backups.copyMaxAttempts"];
      await deps.db
        .update(instanceBackupCopies)
        .set({
          status: isLast ? "failed" : "pending",
          failureCode: "copy_failed",
          failureMessage: messageOf(error),
          nextAttemptAt: isLast ? null : addMinutes(deps.now(), settings["backups.copyRetryMinutes"]),
          finishedAt: isLast ? deps.now() : null,
        })
        .where(ours);
    } finally {
      clearInterval(heartbeat);
    }
  }
}

async function recoverStaleCopies(deps: Deps) {
  const settings = await readSettings(deps.db, ["backups.copyMaxAttempts", "backups.copyStaleMinutes"]);
  const now = deps.now();
  const before = staleBefore(deps, settings["backups.copyStaleMinutes"]);
  const stale = and(
    eq(instanceBackupCopies.status, "running"),
    or(isNull(instanceBackupCopies.heartbeatAt), lt(instanceBackupCopies.heartbeatAt, before)),
  );
  const interrupted = { failureCode: "copy_interrupted", failureMessage: "the upload stopped while the copy was sent" };
  await deps.db
    .update(instanceBackupCopies)
    .set({ ...interrupted, status: "failed", nextAttemptAt: null, finishedAt: now })
    .where(and(stale, gte(instanceBackupCopies.attempts, settings["backups.copyMaxAttempts"])));
  await deps.db
    .update(instanceBackupCopies)
    .set({ ...interrupted, status: "pending", nextAttemptAt: now })
    .where(and(stale, lt(instanceBackupCopies.attempts, settings["backups.copyMaxAttempts"])));
}

async function removeCopies(deps: Deps, backupId: string) {
  const { "backups.copyStaleMinutes": minutes } = await readSettings(deps.db, ["backups.copyStaleMinutes"]);
  const before = staleBefore(deps, minutes);
  const copies = await deps.db
    .select()
    .from(instanceBackupCopies)
    .where(and(eq(instanceBackupCopies.instanceBackupId, backupId), ne(instanceBackupCopies.status, "deleted")));
  let isComplete = true;
  for (const copy of copies) {
    const isLive = copy.status === "running" && copy.heartbeatAt !== null && copy.heartbeatAt >= before;
    const unchanged = and(copyKey(copy), eq(instanceBackupCopies.attempts, copy.attempts));
    const [held] =
      copy.status === "pending"
        ? await deps.db
            .update(instanceBackupCopies)
            .set({ status: "failed", nextAttemptAt: null, finishedAt: deps.now() })
            .where(and(unchanged, eq(instanceBackupCopies.status, "pending")))
            .returning()
        : [copy];
    if (isLive || !held) {
      isComplete = false;
      continue;
    }
    const where = and(unchanged, eq(instanceBackupCopies.status, held.status));
    try {
      if (copy.attempts > 0) {
        const store = await openDestination(deps, deps.db, copy.storageDestinationId);
        await store.remove(copy.prefix);
        if (held.status !== "ok") {
          await store.abortUploads(copy.prefix);
        }
      }
      const [deleted] = await deps.db
        .update(instanceBackupCopies)
        .set({ status: "deleted", finishedAt: deps.now() })
        .where(where)
        .returning();
      isComplete &&= deleted !== undefined;
    } catch (error) {
      isComplete = false;
      await deps.db
        .update(instanceBackupCopies)
        .set({ failureCode: "delete_failed", failureMessage: messageOf(error) })
        .where(where);
    }
  }
  return isComplete;
}

async function expiredBackups(deps: Deps, newestFirst: BackupRow[]) {
  if ((await instanceSetting(deps.db, "instance.profile")) === "cloud") {
    const days = await instanceSetting(deps.db, "cloud.backups.retentionDays");
    const before = daysBefore(deps.now(), days);
    return newestFirst.slice(1).filter((backup) => backup.queuedAt < before);
  }
  const { "backups.retentionCount": keep } = await readSettings(deps.db, ["backups.retentionCount"]);
  return newestFirst.slice(keep);
}

export async function applyRetention(deps: Deps) {
  const done = await deps.db
    .select()
    .from(instanceBackups)
    .where(eq(instanceBackups.status, "ok"))
    .orderBy(desc(instanceBackups.queuedAt), desc(instanceBackups.id));
  for (const backup of await expiredBackups(deps, done)) {
    await unlink(archivePath(deps, backup.id)).catch(() => {});
    const isComplete = await removeCopies(deps, backup.id);
    await deps.db
      .update(instanceBackups)
      .set({ hasLocalCopy: false, ...(isComplete ? { status: "expired" as const } : {}) })
      .where(eq(instanceBackups.id, backup.id));
  }
}

async function failInterrupted(deps: Deps) {
  const { "backups.interruptedAfterMinutes": minutes } = await readSettings(deps.db, [
    "backups.interruptedAfterMinutes",
  ]);
  const before = new Date(deps.now().getTime() - minutes * SECONDS.minute * 1000);
  const stuck = await deps.db
    .select()
    .from(instanceBackups)
    .where(and(eq(instanceBackups.status, "running"), lte(instanceBackups.startedAt, before)));
  for (const backup of stuck) {
    await fail(deps, backup, "interrupted", "the server stopped while the backup was running");
  }
}

async function scheduledTrigger(deps: Deps): Promise<Trigger | null> {
  const settings = await readSettings(deps.db, ["backups.schedule", "backups.catchUpAfterMinutes"]);
  const schedule = settings["backups.schedule"];
  const now = deps.now();
  const [due] = previousCronRuns(schedule, "UTC", now, 1);
  if (!due) {
    return null;
  }
  const [since] = await deps.db
    .select({ id: instanceBackups.id })
    .from(instanceBackups)
    .where(and(gte(instanceBackups.queuedAt, due), ne(instanceBackups.status, "canceled")))
    .limit(1);
  if (since) {
    return null;
  }
  return now.getTime() - due.getTime() > settings["backups.catchUpAfterMinutes"] * SECONDS.minute * 1000
    ? "catch_up"
    : "schedule";
}

export async function runBackupTick(deps: Deps) {
  await failInterrupted(deps);
  await recoverStaleCopies(deps);
  const [queued] = await deps.db
    .select()
    .from(instanceBackups)
    .where(eq(instanceBackups.status, "queued"))
    .orderBy(asc(instanceBackups.queuedAt))
    .limit(1);
  let target = queued ?? null;
  if (!target && (await activeRecoveryKey(deps.db))) {
    const trigger = await scheduledTrigger(deps);
    if (trigger) {
      target = await queueBackup(deps, trigger, { type: "system" }).catch((error: unknown) => {
        if (error instanceof AppError && error.code === "backup_in_progress") {
          return null;
        }
        throw error;
      });
    }
  }
  if (target) {
    await executeBackup(deps, target.id).catch((error: unknown) =>
      deps.log("backups.failed", { id: target?.id, error: String(error) }),
    );
  }
  await deliverCopies(deps);
  await applyRetention(deps);
}

export async function localCopyExists(deps: Pick<Deps, "backups">, backupId: string) {
  return stat(archivePath(deps, backupId)).then(
    () => true,
    () => false,
  );
}

export async function markMissingLocalCopies(deps: Deps) {
  const rows = await deps.db
    .select({ id: instanceBackups.id })
    .from(instanceBackups)
    .where(eq(instanceBackups.hasLocalCopy, true));
  const missing: string[] = [];
  for (const row of rows) {
    if (!(await localCopyExists(deps, row.id))) {
      missing.push(row.id);
    }
  }
  if (missing.length > 0) {
    await deps.db.update(instanceBackups).set({ hasLocalCopy: false }).where(inArray(instanceBackups.id, missing));
  }
}
