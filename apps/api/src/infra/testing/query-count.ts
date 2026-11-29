import type { Db } from "@marquekey/db";
import { drizzle } from "drizzle-orm/postgres-js";

export function countingDb(url: string, ignores: (query: string, params: unknown[]) => boolean = () => false) {
  const counter = { total: 0 };
  const connection = drizzle(url, {
    logger: {
      logQuery(query, params) {
        if (!ignores(query, params)) {
          counter.total += 1;
        }
      },
    },
  });
  const db: Db = connection;
  return {
    db,
    async queriesOf<T>(run: () => Promise<T>): Promise<{ result: T; queries: number }> {
      const before = counter.total;
      const result = await run();
      return { result, queries: counter.total - before };
    },
    close: () => connection.$client.end({ timeout: 5 }),
  };
}
