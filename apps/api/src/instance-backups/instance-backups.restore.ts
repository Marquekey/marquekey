import { instanceBackups, instanceRestores } from "@marquekey/db/instance-backups";
import { defineMessage } from "@marquekey/i18n";
import { newId } from "@marquekey/platform/ids";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { recordInstanceEvent } from "../audit/audit.service.ts";
import type { Deps, Session, Tx } from "../infra/context.ts";
import type { Executor } from "../infra/crypto.ts";
import { type DatabaseDumper, sqlLiteral } from "../infra/database-dump.ts";
import { AppError } from "../infra/errors.ts";
import { assertOperatorReauthenticated } from "../sessions/sessions.service.ts";
import { identityFromKeyFile } from "./instance-backups.age.ts";
import { BackupArchiveError, type OpenedArchive, openArchive } from "./instance-backups.archive.ts";
import { markMissingLocalCopies } from "./instance-backups.run.ts";

export async function openBackupFile(path: string, keyFile: string): Promise<OpenedArchive> {
  const key = await identityFromKeyFile(keyFile);
  if (!key) {
    throw new AppError("wrong_recovery_key", defineMessage("the key file holds no AGE-SECRET-KEY-PQ-1 line"));
  }
  try {
    return await openArchive(path, key.identity);
  } catch (error) {
    if (error instanceof BackupArchiveError) {
      throw new AppError("backup_invalid", defineMessage("the backup cannot be opened: {reason}"), {
        reason: error.message,
      });
    }
    throw error;
  }
}

const VERSION = /^(\d+)\.(\d+)\.(\d+)/;

export function isNewerVersion(candidate: string, running: string): boolean {
  const a = candidate.match(VERSION)?.slice(1).map(Number) ?? [0, 0, 0];
  const b = running.match(VERSION)?.slice(1).map(Number) ?? [0, 0, 0];
  for (let index = 0; index < 3; index++) {
    if ((a[index] ?? 0) !== (b[index] ?? 0)) {
      return (a[index] ?? 0) > (b[index] ?? 0);
    }
  }
  return false;
}

export function pendingRestoreSql(restoreId: string, backup: RestoredBackup, at: Date): string {
  return `insert into public.instance_restores (id, backup_id, backup_created_at, restored_at) values (${[
    restoreId,
    backup.backupId,
    new Date(backup.createdAt).toISOString(),
    at.toISOString(),
  ]
    .map(sqlLiteral)
    .join(", ")});`;
}

export async function restoreDatabase(
  archive: OpenedArchive,
  input: { databaseUrl: string; kek: string; version: string; dumper: DatabaseDumper; timeoutMs: number; now: Date },
) {
  if (isNewerVersion(archive.manifest.version, input.version)) {
    throw new AppError(
      "backup_newer_than_server",
      defineMessage("the backup comes from Marquekey {backup} and this server runs {running}"),
      { backup: archive.manifest.version, running: input.version },
    );
  }
  if (archive.environment.MARQUEKEY_KEK !== input.kek) {
    throw new AppError(
      "backup_invalid",
      defineMessage("MARQUEKEY_KEK differs from the one in the backup; write the .env of the backup first"),
    );
  }
  const backup = { backupId: archive.manifest.backupId, createdAt: archive.manifest.createdAt };
  const restoreId = newId("rst_", input.now);
  await input.dumper.restore(
    input.databaseUrl,
    await archive.dump(),
    input.timeoutMs,
    pendingRestoreSql(restoreId, backup, input.now),
  );
  return restoreId;
}

export interface RestoredBackup {
  backupId: string;
  createdAt: string;
}

export async function markRestored(deps: Deps, backup: RestoredBackup) {
  const now = deps.now();
  const restoreId = await deps.db.transaction(async (tx: Tx) => {
    const [pending] = await tx
      .select()
      .from(instanceRestores)
      .where(isNull(instanceRestores.trustReviewedAt))
      .for("update");
    const row = pending?.backupId === backup.backupId ? pending : await replacePending(tx, backup, now);
    if (row.announcedAt) {
      return row.id;
    }
    await tx
      .update(instanceBackups)
      .set({ status: "canceled", finishedAt: now })
      .where(inArray(instanceBackups.status, ["queued", "running"]));
    await tx.update(instanceRestores).set({ announcedAt: now }).where(eq(instanceRestores.id, row.id));
    await recordInstanceEvent(tx, { type: "system" }, "instance.restored", now, {
      restoreId: row.id,
      backupId: backup.backupId,
      backupCreatedAt: backup.createdAt,
      lostFrom: backup.createdAt,
      lostUntil: row.restoredAt.toISOString(),
    });
    return row.id;
  });
  await markMissingLocalCopies(deps);
  return { restoreId, backupId: backup.backupId, backupCreatedAt: backup.createdAt };
}

async function replacePending(tx: Tx, backup: RestoredBackup, now: Date) {
  await tx.delete(instanceRestores).where(isNull(instanceRestores.trustReviewedAt));
  const [row] = await tx
    .insert(instanceRestores)
    .values({
      id: newId("rst_", now),
      backupId: backup.backupId,
      backupCreatedAt: new Date(backup.createdAt),
      restoredAt: now,
    })
    .returning();
  return row as typeof instanceRestores.$inferSelect;
}

export async function pendingTrustReview(db: Executor) {
  const [row] = await db.select().from(instanceRestores).where(isNull(instanceRestores.trustReviewedAt));
  return row ?? null;
}

export async function isSigningPaused(db: Executor): Promise<boolean> {
  return (await pendingTrustReview(db)) !== null;
}

export async function reportRestorePause(deps: Pick<Deps, "db" | "log">) {
  const pending = await pendingTrustReview(deps.db);
  if (pending) {
    deps.log("restore.signing_paused", { restoreId: pending.id, backupId: pending.backupId });
  }
  return pending !== null;
}

function restoreView(row: typeof instanceRestores.$inferSelect) {
  return {
    id: row.id,
    backupId: row.backupId,
    backupCreatedAt: row.backupCreatedAt.toISOString(),
    restoredAt: row.restoredAt.toISOString(),
  };
}

export async function getPendingRestore(deps: Pick<Deps, "db">) {
  const row = await pendingTrustReview(deps.db);
  return { restore: row ? restoreView(row) : null };
}

export async function confirmTrustReview(deps: Deps, session: Session, id: string) {
  await assertOperatorReauthenticated(deps, session);
  const now = deps.now();
  return deps.db.transaction(async (tx: Tx) => {
    const [row] = await tx
      .update(instanceRestores)
      .set({ trustReviewedAt: now, trustReviewedBy: session.userId })
      .where(and(eq(instanceRestores.id, id), isNull(instanceRestores.trustReviewedAt)))
      .returning();
    if (!row) {
      throw new AppError("restore_review_not_pending", defineMessage("the restore {id} has no review pending"), {
        id,
      });
    }
    await recordInstanceEvent(tx, { type: "user", id: session.userId }, "instance.trust_reviewed", now, {
      restoreId: id,
      backupId: row.backupId,
    });
    return { restore: null };
  });
}
