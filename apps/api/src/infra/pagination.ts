import { cursorSchema } from "@marquekey/contracts/primitives";
import { type Db, millisecondKey, millisecondValue, type Tx } from "@marquekey/db";
import { defineMessage } from "@marquekey/i18n";
import type { IdPrefix } from "@marquekey/platform/ids";
import { asc, type Column, desc, type SQL, sql } from "drizzle-orm";
import { z } from "zod";
import { AppError } from "./errors.ts";
import { readSettings } from "./settings.ts";

export interface PageRequest {
  cursor?: string | undefined;
  limit?: number | undefined;
}

export type SortValue = string | Date;

interface Position {
  key: string;
  id: string;
}

export interface PageWindow {
  after: Position | null;
  limit: number;
}

export interface Page<T> {
  data: T[];
  nextCursor: string | null;
}

export interface Keyset {
  sort: Column;
  id: Column;
  direction: "asc" | "desc";
}

const PositionSchema = z.strictObject({ key: z.string().max(200), id: z.string().max(64) });
const INTEGER_KEY = /^-?\d{1,15}$/;
const INTEGER_COLUMNS = new Set(["PgInteger", "PgSmallInt", "PgBigInt53", "PgSerial"]);

function invalidCursor() {
  return new AppError("invalid_cursor", defineMessage("cursor: start again from the first page"));
}

function decodeCursor(cursor: string, prefix: IdPrefix): Position {
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
  } catch {
    throw invalidCursor();
  }
  const position = PositionSchema.safeParse(parsed);
  if (!position.success || !position.data.id.startsWith(prefix)) {
    throw invalidCursor();
  }
  return position.data;
}

function encodeCursor(key: SortValue, id: string): string {
  const position: Position = { key: key instanceof Date ? key.toISOString() : key, id };
  return cursorSchema.parse(Buffer.from(JSON.stringify(position)).toString("base64url"));
}

export async function pageWindow(db: Db | Tx, request: PageRequest, prefix: IdPrefix): Promise<PageWindow> {
  const settings = await readSettings(db, ["pagination.defaultLimit", "pagination.maxLimit"]);
  const max = settings["pagination.maxLimit"];
  const limit = request.limit ?? settings["pagination.defaultLimit"];
  if (limit > max) {
    throw new AppError("invalid_request", defineMessage("limit: a page has at most {max} items"), { max });
  }
  return { after: request.cursor === undefined ? null : decodeCursor(request.cursor, prefix), limit };
}

function sortKey(column: Column): SQL {
  return column.columnType === "PgTimestamp" ? millisecondKey(column) : sql`${column}`;
}

function positionValue(column: Column, key: string): SQL {
  if (column.columnType === "PgTimestamp") {
    const at = new Date(key);
    if (Number.isNaN(at.getTime()) || at.toISOString() !== key) {
      throw invalidCursor();
    }
    return millisecondValue(key);
  }
  if (INTEGER_COLUMNS.has(column.columnType) && !INTEGER_KEY.test(key)) {
    throw invalidCursor();
  }
  return sql`${key}`;
}

export function afterPosition(window: PageWindow, keyset: Keyset): SQL | undefined {
  if (!window.after) {
    return undefined;
  }
  const value = positionValue(keyset.sort, window.after.key);
  const key = sortKey(keyset.sort);
  const operator = keyset.direction === "asc" ? sql.raw(">") : sql.raw("<");
  return sql`(${key}, ${keyset.id}) ${operator} (${value}, ${window.after.id}::text)`;
}

export function orderOf(keyset: Keyset): SQL[] {
  const direction = keyset.direction === "asc" ? asc : desc;
  return [direction(sortKey(keyset.sort)), direction(keyset.id)];
}

export function toPage<T, R>(
  rows: T[],
  window: PageWindow,
  positionOf: (row: T) => { key: SortValue; id: string },
  serialize: (row: T) => R,
): Page<R> {
  const items = rows.slice(0, window.limit);
  const last = items.at(-1);
  const position = last ? positionOf(last) : null;
  return {
    data: items.map(serialize),
    nextCursor: rows.length > window.limit && position ? encodeCursor(position.key, position.id) : null,
  };
}
