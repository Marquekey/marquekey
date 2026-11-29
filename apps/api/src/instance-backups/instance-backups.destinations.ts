import { instanceBackupDestinations } from "@marquekey/db/instance-backups";
import { defineMessage } from "@marquekey/i18n";
import { asc } from "drizzle-orm";
import { recordInstanceEvent } from "../audit/audit.service.ts";
import type { Actor, Deps, Session, Tx } from "../infra/context.ts";
import type { Executor } from "../infra/crypto.ts";
import { AppError, notFound } from "../infra/errors.ts";
import { readSettings } from "../infra/settings.ts";
import { existingDestinationIds } from "../storage-destinations/storage-destinations.service.ts";

export async function backupDestinationIds(db: Executor): Promise<string[]> {
  const rows = await db.select().from(instanceBackupDestinations).orderBy(asc(instanceBackupDestinations.position));
  return rows.map((row) => row.storageDestinationId);
}

export function setBackupDestinations(deps: Deps, session: Session, destinationIds: string[]) {
  return setBackupDestinationsAs(deps, { type: "user", id: session.userId }, destinationIds);
}

export async function setBackupDestinationsAs(deps: Deps, actor: Actor, destinationIds: string[]) {
  const now = deps.now();
  const unique = [...new Set(destinationIds)];
  return deps.db.transaction(async (tx: Tx) => {
    const { "backups.maxDestinations": max } = await readSettings(tx, ["backups.maxDestinations"]);
    if (unique.length > max) {
      throw new AppError(
        "invalid_request",
        defineMessage("destinationIds: choose up to {max} destinations"),
        { max },
        { setting: "destinationIds" },
      );
    }
    if ((await existingDestinationIds(tx, unique)).length !== unique.length) {
      throw notFound("route");
    }
    await tx.delete(instanceBackupDestinations);
    if (unique.length > 0) {
      await tx
        .insert(instanceBackupDestinations)
        .values(unique.map((storageDestinationId, position) => ({ storageDestinationId, position })));
    }
    await recordInstanceEvent(tx, actor, "instance_backup.destinations_updated", now, {
      destinationIds: unique,
    });
    return { destinationIds: unique };
  });
}
