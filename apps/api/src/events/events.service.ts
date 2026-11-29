import { auditSettings } from "@marquekey/db/enterprise/audit";
import { events } from "@marquekey/db/events";
import { EVENTS_REVOKE } from "@marquekey/db/rls";
import { vendors } from "@marquekey/db/vendors";
import { daysBefore } from "@marquekey/platform/time";
import { type AnyColumn, and, eq, gte, inArray, isNull, lte, or, type SQL, sql } from "drizzle-orm";
import { capabilityStatus } from "../capabilities/capabilities.service.ts";
import { planQuotaOf } from "../cloud-plans/cloud-plans.service.ts";
import { inBatches } from "../infra/batches.ts";
import type { BaseDeps, Deps, Principal } from "../infra/context.ts";
import { ownerDb } from "../infra/db.ts";
import { afterPosition, type Keyset, orderOf, type PageRequest, pageWindow, toPage } from "../infra/pagination.ts";
import { resellerVisible } from "../infra/scope.ts";
import { readSettings, readVendorSettings, vendorSetting } from "../infra/settings.ts";

const EVENTS_ORDER: Keyset = { sort: events.at, id: events.id, direction: "desc" };

type EventRow = typeof events.$inferSelect;

export interface EventFilters extends PageRequest {
  productId?: string | undefined;
  licenseId?: string | undefined;
  customerId?: string | undefined;
  action?: string | undefined;
  actorId?: string | undefined;
  from?: string | undefined;
  to?: string | undefined;
}

export function eventView(row: EventRow) {
  return {
    id: row.id,
    at: row.at.toISOString(),
    mode: row.mode,
    productId: row.productId,
    actorType: row.actorType,
    actorId: row.actorId,
    action: row.action,
    licenseId: row.licenseId,
    customerId: row.customerId,
    requestId: row.requestId,
    data: row.data,
  };
}

export function actionFilter(action: string): SQL {
  return action.endsWith(".*")
    ? sql`${events.action} like ${`${action.slice(0, -1).replaceAll("_", "\\_")}%`}`
    : eq(events.action, action);
}

export function visibleEvents(
  principal: Pick<Principal, "vendorId" | "mode" | "resellerId" | "apiKey" | "productIds">,
): SQL | undefined {
  const keyProducts = principal.productIds;
  return and(
    eq(events.vendorId, principal.vendorId),
    principal.mode === "live" ? or(eq(events.mode, "live"), isNull(events.mode)) : eq(events.mode, principal.mode),
    resellerVisible(events.resellerId, principal),
    keyProducts ? inArray(events.productId, [...keyProducts]) : undefined,
  );
}

export interface Retention {
  purgeDays: number | null;
  visibleDays: number;
}

export async function retentionOf(
  deps: Pick<Deps, "db" | "secrets" | "now" | "log" | "marquekeyPublicKeys">,
  vendorId: string,
): Promise<Retention> {
  const planDays = await planQuotaOf(deps.db, vendorId, "events.retentionDays", deps.now());
  const communityDays =
    planDays ?? (await readVendorSettings(deps.db, vendorId, ["events.retentionDays"]))["events.retentionDays"];
  const [extended] = await deps.db
    .select({ retentionDays: auditSettings.retentionDays })
    .from(auditSettings)
    .where(eq(auditSettings.vendorId, vendorId));
  if (!extended) {
    return { purgeDays: communityDays, visibleDays: communityDays };
  }
  if ((await capabilityStatus(deps, "audit.advanced", vendorId)) !== "enabled") {
    return { purgeDays: null, visibleDays: communityDays };
  }
  const days = Math.max(
    communityDays,
    Math.min(extended.retentionDays, await vendorSetting(deps.db, vendorId, "audit.advanced.maxRetentionDays")),
  );
  return { purgeDays: days, visibleDays: days };
}

export async function listEvents(
  deps: Pick<Deps, "db" | "secrets" | "now" | "log" | "marquekeyPublicKeys">,
  principal: Principal,
  filters: EventFilters,
) {
  const window = await pageWindow(deps.db, filters, "evt_");
  const { visibleDays } = await retentionOf(deps, principal.vendorId);
  const rows = await deps.db
    .select()
    .from(events)
    .where(
      and(
        visibleEvents(principal),
        gte(events.at, daysBefore(deps.now(), visibleDays)),
        filters.productId ? eq(events.productId, filters.productId) : undefined,
        filters.licenseId ? eq(events.licenseId, filters.licenseId) : undefined,
        filters.customerId ? eq(events.customerId, filters.customerId) : undefined,
        filters.action ? actionFilter(filters.action) : undefined,
        filters.actorId ? eq(events.actorId, filters.actorId) : undefined,
        filters.from ? gte(events.at, new Date(filters.from)) : undefined,
        filters.to ? lte(events.at, new Date(filters.to)) : undefined,
        afterPosition(window, EVENTS_ORDER),
      ),
    )
    .orderBy(...orderOf(EVENTS_ORDER))
    .limit(window.limit + 1);
  return toPage(rows, window, (row) => ({ key: row.at, id: row.id }), eventView);
}

export interface EventRef {
  vendorId: string;
  eventId: string;
  eventAt: Date;
}

export function sameEvent(ref: { vendorId: AnyColumn; eventId: AnyColumn; eventAt: AnyColumn }): SQL | undefined {
  return and(eq(events.vendorId, ref.vendorId), eq(events.id, ref.eventId), eq(events.at, ref.eventAt));
}

export async function eventOf(db: BaseDeps["db"], ref: EventRef): Promise<EventRow | null> {
  const [found] = await db
    .select()
    .from(events)
    .where(and(eq(events.vendorId, ref.vendorId), eq(events.id, ref.eventId), eq(events.at, ref.eventAt)));
  return found ?? null;
}

export async function eventActionOf(db: BaseDeps["db"], ref: EventRef): Promise<string | null> {
  return (await eventOf(db, ref))?.action ?? null;
}

export async function ensureEventPartitions(deps: Pick<Deps, "db" | "owner" | "now">) {
  const { "events.partitionsAheadMonths": months } = await readSettings(deps.db, ["events.partitionsAheadMonths"]);
  await deps.db.execute(
    sql`select ensure_month_partitions_at('events', ${months}, ${deps.now().toISOString()}::timestamptz)`,
  );
  await ownerDb(deps).execute(sql.raw(EVENTS_REVOKE));
}

export async function purgeExpiredEvents(
  deps: Pick<Deps, "db" | "owner" | "secrets" | "now" | "log" | "marquekeyPublicKeys">,
): Promise<number> {
  const { "events.purgeBatchSize": batch } = await readSettings(deps.db, ["events.purgeBatchSize"]);
  const vendorIds = await deps.db.select({ id: vendors.id }).from(vendors);
  let removed = 0;
  for (const { id } of vendorIds) {
    const { purgeDays: days } = await retentionOf(deps, id);
    if (days === null) {
      continue;
    }
    const cutoff = daysBefore(deps.now(), days);
    removed += await inBatches(batch, () =>
      ownerDb(deps).transaction(async (tx) => {
        await tx.execute(sql`select set_config('marquekey.retention', 'on', true)`);
        const deleted = await tx.execute(sql`
          delete from events where (id, at) in (
            select id, at from events where vendor_id = ${id} and at < ${cutoff.toISOString()}::timestamptz
            order by at limit ${batch})
          returning 1`);
        return deleted.length;
      }),
    );
  }
  return removed;
}
