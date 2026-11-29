import { siemDestinations } from "@marquekey/db/enterprise/siem";
import { events } from "@marquekey/db/events";
import { resellers } from "@marquekey/db/resellers";
import { addSeconds } from "@marquekey/platform/time";
import { and, asc, eq, lt, type SQL, sql } from "drizzle-orm";
import { recordEvent } from "../../audit/audit.service.ts";
import { capabilityStatus } from "../../capabilities/capabilities.service.ts";
import type { Deps } from "../../infra/context.ts";
import { withVendor } from "../../infra/db.ts";
import { failureOf } from "../../infra/errors.ts";
import { drainQueue, excludingVendors } from "../../infra/queue.ts";
import { readSettings, readVendorSettings } from "../../infra/settings.ts";
import { emitNotice } from "../../notifications/notifications.service.ts";
import type { SiemDocument } from "./siem.providers.ts";
import { type SiemDestinationRow, type SiemFailure, sendDocuments } from "./siem.send.ts";

type EventRow = typeof events.$inferSelect;

interface Claim {
  vendorId: string;
  id: string;
}

export function documentOf(row: EventRow): SiemDocument {
  return {
    id: row.id,
    type: row.action,
    at: row.at.toISOString(),
    vendorId: row.vendorId,
    productId: row.productId,
    mode: row.mode,
    actorType: row.actorType,
    actorId: row.actorId,
    licenseId: row.licenseId,
    customerId: row.customerId,
    resellerId: row.resellerId,
    requestId: row.requestId,
    data: row.data,
  };
}

export function matchesFilter(filter: readonly string[], action: string): boolean {
  return (
    filter.length === 0 ||
    filter.some((pattern) => (pattern.endsWith(".*") ? action.startsWith(pattern.slice(0, -1)) : pattern === action))
  );
}

export function isExported(
  destination: Pick<SiemDestinationRow, "eventFilter" | "productIds">,
  row: EventRow & { resellerAccess: string | null },
): boolean {
  const isLiveData = row.mode === "live" || row.mode === null;
  const isVisible = row.resellerId === null || row.resellerAccess === "full";
  const isProduct =
    destination.productIds === null || (row.productId !== null && destination.productIds.includes(row.productId));
  return isLiveData && isVisible && isProduct && matchesFilter(destination.eventFilter, row.action);
}

async function claimNext(
  deps: Pick<Deps, "db" | "now">,
  holdSeconds: number,
  busyVendors: readonly string[],
  visited: ReadonlySet<string>,
): Promise<Claim | null> {
  const now = deps.now();
  const lockedUntil = addSeconds(now, holdSeconds);
  const skipped =
    visited.size === 0
      ? sql``
      : sql`and id not in (${sql.join(
          [...visited].map((id) => sql`${id}`),
          sql`, `,
        )})`;
  const [claimed] = await deps.db.execute<{ id: string; vendor_id: string }>(sql`
    update siem_destinations
       set locked_until = ${lockedUntil.toISOString()}::timestamptz
     where id = (
       select id from siem_destinations
        where status in ('active', 'failing')
          and (next_attempt_at is null or next_attempt_at <= ${now.toISOString()}::timestamptz)
          and (locked_until is null or locked_until < ${now.toISOString()}::timestamptz)
          ${excludingVendors(busyVendors)}
          ${skipped}
        order by next_attempt_at nulls first, created_at
        limit 1
        for update skip locked)
    returning id, vendor_id`);
  return claimed ? { id: claimed.id, vendorId: claimed.vendor_id } : null;
}

function ownedBy(row: Pick<SiemDestinationRow, "id" | "vendorId">, lockedUntil: Date): SQL | undefined {
  return and(
    eq(siemDestinations.vendorId, row.vendorId),
    eq(siemDestinations.id, row.id),
    eq(siemDestinations.lockedUntil, lockedUntil),
  );
}

async function readBatch(deps: Deps, row: SiemDestinationRow, limit: number, lagSeconds: number) {
  const cursor =
    row.cursorAt && row.cursorEventId !== null
      ? sql`(${events.at}, ${events.id}) > (${row.cursorAt.toISOString()}::timestamptz, ${row.cursorEventId})`
      : undefined;
  return deps.db
    .select({
      event: events,
      resellerAccess: sql<
        string | null
      >`(select ${resellers.vendorAccess} from ${resellers} where ${resellers.vendorId} = ${events.vendorId} and ${resellers.id} = ${events.resellerId} limit 1)`,
    })
    .from(events)
    .where(and(eq(events.vendorId, row.vendorId), lt(events.at, addSeconds(deps.now(), -lagSeconds)), cursor))
    .orderBy(asc(events.at), asc(events.id))
    .limit(limit)
    .then((rows) => rows.map((found) => ({ ...found.event, resellerAccess: found.resellerAccess })));
}

async function release(deps: Deps, row: SiemDestinationRow, lockedUntil: Date) {
  await deps.db.update(siemDestinations).set({ lockedUntil: null }).where(ownedBy(row, lockedUntil));
}

async function advance(
  deps: Deps,
  row: SiemDestinationRow,
  lockedUntil: Date,
  last: EventRow,
  hasSent: boolean,
  renewedUntil: Date,
): Promise<boolean> {
  const now = deps.now();
  const wasFailing = row.status === "failing";
  return deps.db.transaction(async (tx) => {
    const [updated] = await tx
      .update(siemDestinations)
      .set({
        cursorAt: last.at,
        cursorEventId: last.id,
        ...(hasSent
          ? { lastDeliveredAt: now, attempts: 0, failingSince: null, nextAttemptAt: null, lastError: null }
          : {}),
        ...(hasSent && wasFailing ? { status: "active" as const } : {}),
        lockedUntil: renewedUntil,
      })
      .where(ownedBy(row, lockedUntil))
      .returning({ id: siemDestinations.id });
    if (!updated) {
      return false;
    }
    if (hasSent && wasFailing) {
      await recordEvent(
        tx,
        { type: "system" },
        {
          action: "siem.destination_recovered",
          vendorId: row.vendorId,
          at: now,
          data: { destinationId: row.id, provider: row.provider },
        },
      );
    }
    return true;
  });
}

async function fail(deps: Deps, row: SiemDestinationRow, lockedUntil: Date, error: SiemFailure) {
  const now = deps.now();
  const vendor = await readVendorSettings(deps.db, row.vendorId, [
    "siem.retryMaxMinutes",
    "siem.backoffBaseSeconds",
    "siem.backoffMaxSeconds",
  ]);
  const attempts = row.attempts + 1;
  const delay = Math.min(
    vendor["siem.backoffBaseSeconds"] * 2 ** Math.min(attempts - 1, 20),
    vendor["siem.backoffMaxSeconds"],
  );
  const failingSince = row.failingSince ?? now;
  const isOverdue = now.getTime() - failingSince.getTime() >= vendor["siem.retryMaxMinutes"] * 60_000;
  const becomesFailing = row.status === "active" && isOverdue;
  await deps.db.transaction(async (tx) => {
    const [updated] = await tx
      .update(siemDestinations)
      .set({
        attempts,
        failingSince,
        lastError: error,
        nextAttemptAt: addSeconds(now, delay),
        lockedUntil: null,
        ...(becomesFailing ? { status: "failing" as const } : {}),
      })
      .where(ownedBy(row, lockedUntil))
      .returning({ id: siemDestinations.id });
    if (!updated || !becomesFailing) {
      return;
    }
    await recordEvent(
      tx,
      { type: "system" },
      {
        action: "siem.destination_failing",
        vendorId: row.vendorId,
        at: now,
        data: { destinationId: row.id, provider: row.provider, reason: error, attempts },
      },
    );
    await emitNotice(tx, {
      type: "siem.destination_failing",
      vendorId: row.vendorId,
      resellerId: null,
      subject: { type: "siem_destination", ref: row.id, name: row.name },
      data: { destinationId: row.id, provider: row.provider, reason: error, attempts },
      dedupeKey: `siem:${row.id}:${failingSince.getTime()}`,
      at: now,
    });
  });
}

async function deliver(base: Deps, claim: Claim) {
  const deps = await withVendor(base, claim.vendorId);
  const [loaded] = await deps.db
    .select()
    .from(siemDestinations)
    .where(and(eq(siemDestinations.vendorId, claim.vendorId), eq(siemDestinations.id, claim.id)));
  if (!loaded?.lockedUntil) {
    return;
  }
  let row = loaded;
  let lockedUntil = loaded.lockedUntil;
  if ((await capabilityStatus(deps, "events.siem", claim.vendorId)) !== "enabled") {
    await release(deps, row, lockedUntil);
    return;
  }
  const settings = await readSettings(deps.db, ["webhooks.timeoutSeconds", "webhooks.lockSeconds"]);
  const hold = settings["webhooks.timeoutSeconds"] + settings["webhooks.lockSeconds"];
  const vendor = await readVendorSettings(deps.db, claim.vendorId, ["siem.batchSize", "siem.lagSeconds"]);
  for (;;) {
    const batch = await readBatch(deps, row, vendor["siem.batchSize"], vendor["siem.lagSeconds"]);
    const last = batch.at(-1);
    if (!last) {
      await release(deps, row, lockedUntil);
      return;
    }
    const documents = batch.filter((found) => isExported(row, found)).map(documentOf);
    if (documents.length > 0) {
      const outcome = await sendDocuments(deps, row, documents);
      if (outcome.error !== null) {
        await fail(deps, row, lockedUntil, outcome.error);
        return;
      }
    }
    const renewedUntil = addSeconds(deps.now(), hold);
    if (!(await advance(deps, row, lockedUntil, last, documents.length > 0, renewedUntil))) {
      return;
    }
    if (batch.length < vendor["siem.batchSize"]) {
      await release(deps, row, renewedUntil);
      return;
    }
    const [fresh] = await deps.db
      .select()
      .from(siemDestinations)
      .where(and(eq(siemDestinations.vendorId, claim.vendorId), eq(siemDestinations.id, claim.id)));
    if (!fresh) {
      return;
    }
    row = fresh;
    lockedUntil = renewedUntil;
  }
}

export async function sweepSiem(deps: Deps): Promise<number> {
  const settings = await readSettings(deps.db, [
    "webhooks.batchSize",
    "webhooks.maxPerVendorPerSweep",
    "webhooks.lockSeconds",
    "webhooks.timeoutSeconds",
  ]);
  const hold = settings["webhooks.timeoutSeconds"] + settings["webhooks.lockSeconds"];
  const visited = new Set<string>();
  return drainQueue({
    slots: settings["webhooks.batchSize"],
    perVendor: settings["webhooks.maxPerVendorPerSweep"],
    claim: async (busyVendors) => {
      const claim = await claimNext(deps, hold, busyVendors, visited);
      if (claim) {
        visited.add(claim.id);
      }
      return claim;
    },
    run: (claim) => deliver(deps, claim),
    onFailure: (claim, error) => deps.log("siem.deliver_failed", { destinationId: claim.id, ...failureOf(error) }),
  });
}
