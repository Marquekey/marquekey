import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { MIGRATIONS_FOLDER } from "@marquekey/db/migrate";
import { defineMessage } from "@marquekey/i18n";
import { sql } from "drizzle-orm";
import { z } from "zod";
import type { BaseDeps } from "../infra/context.ts";
import { AppError } from "../infra/errors.ts";
import { keyEncryptionKeyOpensData, keyEncryptionKeysOf } from "../infra/kek-rotation.ts";

const DATABASE_TIMEOUT_MS = 2_000;
const JournalSchema = z.object({ entries: z.array(z.object({ tag: z.string() })) });

async function withTimeout<T>(work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`no answer in ${DATABASE_TIMEOUT_MS} ms`)), DATABASE_TIMEOUT_MS);
  });
  try {
    return await Promise.race([work, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

export async function checkReadiness(deps: BaseDeps) {
  const journal = JournalSchema.parse(
    JSON.parse(await readFile(join(MIGRATIONS_FOLDER, "meta/_journal.json"), "utf8")),
  );
  const applied = await withTimeout(
    deps.db.execute<{ count: number }>(sql`select count(*)::int as count from drizzle.__drizzle_migrations`),
  ).catch(() => {
    throw new AppError("service_unavailable", defineMessage("the database is not reachable"));
  });
  if ((applied[0]?.count ?? 0) < journal.entries.length) {
    throw new AppError("service_unavailable", defineMessage("the database migrations are not applied yet"));
  }
  if (!(await keyEncryptionKeyOpensData(deps.db, keyEncryptionKeysOf(deps.config)))) {
    throw new AppError(
      "service_unavailable",
      defineMessage(
        "MARQUEKEY_KEK opens no data key of this server; restore the .env or run marquekey-admin kek recover",
      ),
    );
  }
  return { status: "ok" as const, database: "up" as const, migrations: journal.entries.length };
}
