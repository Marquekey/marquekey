import { events } from "@marquekey/db/events";
import { defineMessage } from "@marquekey/i18n";
import { and, eq, gte, lte, type SQL, sql } from "drizzle-orm";
import { eventView, visibleEvents } from "../../events/events.service.ts";
import type { BaseDeps, Principal } from "../../infra/context.ts";
import { AppError } from "../../infra/errors.ts";
import { afterPosition, type Keyset, orderOf, type PageRequest, pageWindow, toPage } from "../../infra/pagination.ts";
import { resellerVisible } from "../../infra/scope.ts";

const ORDER: Keyset = { sort: events.at, id: events.id, direction: "desc" };

export interface SearchFilters {
  actorId?: string | undefined;
  action?: string | undefined;
  productId?: string | undefined;
  mode?: string | undefined;
  licenseId?: string | undefined;
  customerId?: string | undefined;
  resellerId?: string | undefined;
  from?: string | undefined;
  to?: string | undefined;
  q?: string | undefined;
  data?: string | undefined;
}

export type Visibility = Pick<Principal, "vendorId" | "mode" | "resellerId" | "apiKey" | "productIds">;

function escapeLike(text: string): string {
  return text.replace(/[\\%_]/g, (character) => `\\${character}`);
}

function containment(raw: string): SQL {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    parsed = null;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new AppError("invalid_request", defineMessage("data: send a JSON object with the fields to match"));
  }
  return sql`${events.data} @> ${JSON.stringify(parsed)}::jsonb`;
}

export function searchWhere(visibility: Visibility, filters: SearchFilters): SQL | undefined {
  return and(
    visibleEvents(visibility),
    filters.actorId ? eq(events.actorId, filters.actorId) : undefined,
    filters.action ? sql`${events.action} like ${`${escapeLike(filters.action.replace(/\*$/, ""))}%`}` : undefined,
    filters.productId ? eq(events.productId, filters.productId) : undefined,
    filters.mode ? eq(events.mode, filters.mode) : undefined,
    filters.licenseId ? eq(events.licenseId, filters.licenseId) : undefined,
    filters.customerId ? eq(events.customerId, filters.customerId) : undefined,
    filters.resellerId
      ? and(eq(events.resellerId, filters.resellerId), resellerVisible(events.resellerId, visibility))
      : undefined,
    filters.from ? gte(events.at, new Date(filters.from)) : undefined,
    filters.to ? lte(events.at, new Date(filters.to)) : undefined,
    filters.q ? sql`${events.data}::text ilike ${`%${escapeLike(filters.q)}%`}` : undefined,
    filters.data ? containment(filters.data) : undefined,
  );
}

export async function searchEvents(
  deps: Pick<BaseDeps, "db">,
  principal: Principal,
  filters: SearchFilters & PageRequest,
) {
  const window = await pageWindow(deps.db, filters, "evt_");
  const rows = await deps.db
    .select()
    .from(events)
    .where(and(searchWhere(principal, filters), afterPosition(window, ORDER)))
    .orderBy(...orderOf(ORDER))
    .limit(window.limit + 1);
  return toPage(
    rows,
    window,
    (row) => ({ key: row.at, id: row.id }),
    (row) => ({ ...eventView(row), resellerId: row.resellerId }),
  );
}
