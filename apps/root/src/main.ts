import { runRootMigrations } from "@marquekey/db/root-migrate";
import { createApp } from "./app.ts";
import { loadConfig } from "./infra/config.ts";
import { createDb } from "./infra/db.ts";

export async function bootstrap() {
  const config = loadConfig();
  await runRootMigrations(config.DATABASE_URL);
  const { db, close } = createDb(config.DATABASE_URL);
  return { app: createApp({ db, config, now: () => new Date() }), config, close };
}
