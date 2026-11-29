import { type AnyColumn, type SQL, sql } from "drizzle-orm";

export function millisecondKey(column: AnyColumn): SQL {
  return sql`date_trunc('milliseconds', ${column} at time zone 'UTC')`;
}

export function millisecondValue(iso: string): SQL {
  return sql`date_trunc('milliseconds', ${iso}::timestamptz at time zone 'UTC')`;
}
