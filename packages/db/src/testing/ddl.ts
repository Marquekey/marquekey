import { generateDrizzleJson, generateMigration } from "drizzle-kit/api";

type Executor = { unsafe: (query: string) => PromiseLike<unknown> };

export async function ddlFor(tables: Record<string, unknown>): Promise<string[]> {
  return await generateMigration(generateDrizzleJson({}), generateDrizzleJson(tables));
}

export async function applyStatements(sql: Executor, statements: readonly string[]) {
  for (const statement of statements) {
    await sql.unsafe(statement);
  }
}
