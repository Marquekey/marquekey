import { runMigrations } from "@marquekey/db/migrate";
import { z } from "zod";
import type { AdminCommand } from "../infra/admin.registry.ts";
import { ownerUrl } from "../infra/db.ts";
import { defaultOf, readSettings } from "../infra/settings.ts";
import { renderEnvironment } from "./instance-backups.archive.ts";
import { markRestored, openBackupFile, restoreDatabase } from "./instance-backups.restore.ts";
import { archivePath, executeBackup, queueBackup } from "./instance-backups.run.ts";
import { listBackups } from "./instance-backups.service.ts";

const MINUTE_MS = 60_000;

const MarkedBackup = z.object({ backupId: z.string().regex(/^(bkp|iupd)_[0-9A-Z]{26}$/), createdAt: z.iso.datetime() });

export const commands: AdminCommand[] = [
  {
    usage: "backup now",
    run: async (deps, _args, io) => {
      const queued = await queueBackup(deps, "manual", { type: "system" });
      const done = await executeBackup(deps, queued.id);
      io.out(`${done.id} ${archivePath(deps, done.id)}`);
      io.err(`saved ${done.sizeBytes ?? 0} bytes; copies to the backup destinations run now`);
    },
  },
  {
    usage: "backup list",
    run: async (deps, _args, io) => {
      const { data } = await listBackups(deps, {});
      for (const item of data) {
        io.out(
          [item.id, item.status, item.queuedAt, item.sizeBytes ?? "-", item.hasLocalCopy ? "local" : "remote"].join(
            "\t",
          ),
        );
      }
    },
  },
  {
    usage: "backup open-secrets <file>",
    needs: "nothing",
    run: async (_deps, args, io) => {
      const archive = await openBackupFile(args[2] ?? "", await io.stdin());
      io.out(renderEnvironment(archive.environment).trimEnd());
    },
  },
  {
    usage: "backup manifest <file>",
    needs: "nothing",
    run: async (_deps, args, io) => {
      const { manifest } = await openBackupFile(args[2] ?? "", await io.stdin());
      io.out(`BACKUP_ID=${manifest.backupId}`);
      io.out(`CREATED_AT=${manifest.createdAt}`);
      io.out(`VERSION=${manifest.version}`);
    },
  },
  {
    usage: "backup restore-database <file>",
    needs: "database",
    run: async (deps, args, io) => {
      const archive = await openBackupFile(args[2] ?? "", await io.stdin());
      const { "backups.restoreTimeoutMinutes": minutes } = await readSettings(deps.db, [
        "backups.restoreTimeoutMinutes",
      ]).catch(() => ({ "backups.restoreTimeoutMinutes": defaultOf("backups.restoreTimeoutMinutes") }));
      await restoreDatabase(archive, {
        databaseUrl: ownerUrl(deps.config),
        kek: deps.config.MARQUEKEY_KEK,
        version: deps.config.MARQUEKEY_VERSION,
        dumper: deps.backups.dumper,
        timeoutMs: minutes * MINUTE_MS,
        now: deps.now(),
      });
      await runMigrations(ownerUrl(deps.config));
      const restored = await markRestored(deps, {
        backupId: archive.manifest.backupId,
        createdAt: archive.manifest.createdAt,
      });
      io.out(`${restored.restoreId} ${restored.backupId} ${restored.backupCreatedAt}`);
      io.err("signing stays paused until an operator confirms the review of the chain of trust in the dashboard");
    },
  },
  {
    usage: "backup mark-restored <backup> <created>",
    run: async (deps, args, io) => {
      const backup = MarkedBackup.parse({ backupId: args[2], createdAt: args[3] });
      const restored = await markRestored(deps, backup);
      io.out(`${restored.restoreId} ${restored.backupId}`);
    },
  },
];
