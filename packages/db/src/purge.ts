import { eq, inArray, type SQL } from "drizzle-orm";
import type { PgColumn, PgTable } from "drizzle-orm/pg-core";
import type { Tx } from "./index.ts";

export interface PurgeScope {
  vendorId: string;
  productId: string | null;
  mode: string;
  at: Date;
}

export interface PurgeMemory {
  remember: (name: string, ids: string[]) => void;
  recall: (name: string) => string[];
}

export interface TestDataPurge<Services = void> {
  name: string;
  order: number;
  run: (tx: Tx, scope: PurgeScope, limit: number, memory: PurgeMemory, services: Services) => Promise<number>;
}

export const isPurgedMode = (column: PgColumn, scope: Pick<PurgeScope, "mode">): SQL => eq(column, scope.mode);

export async function deleteWhere(
  tx: Tx,
  table: PgTable,
  idColumn: PgColumn,
  where: SQL | undefined,
  limit: number,
): Promise<number> {
  const rows = await tx.select({ id: idColumn }).from(table).where(where).limit(limit);
  const ids = rows.map((row) => String(row.id));
  if (ids.length === 0) {
    return 0;
  }
  await tx.delete(table).where(inArray(idColumn, ids));
  return ids.length;
}

export const PURGED_LICENSE_CUSTOMERS = "customers_of_purged_licenses";
