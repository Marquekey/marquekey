import { sql } from "drizzle-orm";
import type { Config } from "../infra/config.ts";
import type { Tx } from "../infra/context.ts";
import { databaseRoleStatements } from "../infra/db.ts";

export async function seedDatabaseRoles(tx: Tx, config: Config): Promise<void> {
  for (const statement of databaseRoleStatements(config)) {
    await tx.execute(sql.raw(statement));
  }
}
