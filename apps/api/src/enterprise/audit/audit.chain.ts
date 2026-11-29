import { createHash } from "node:crypto";
import { auditChain, auditSettings } from "@marquekey/db/enterprise/audit";
import { events } from "@marquekey/db/events";
import { vendors } from "@marquekey/db/vendors";
import { defineMessage } from "@marquekey/i18n";
import { addDays } from "@marquekey/platform/time";
import { and, asc, eq, gte, lt, type SQL, sql } from "drizzle-orm";
import { recordForPrincipal } from "../../audit/audit.service.ts";
import { capabilityStatus } from "../../capabilities/capabilities.service.ts";
import { retentionOf } from "../../events/events.service.ts";
import type { Deps, Principal } from "../../infra/context.ts";
import { withVendor } from "../../infra/db.ts";
import { AppError, failureOf } from "../../infra/errors.ts";
import { enforceRateLimit } from "../../infra/rate-limit.ts";
import { instanceSetting, vendorSetting } from "../../infra/settings.ts";
import { assertVendorWide } from "./audit.exports.ts";
import { canonicalize } from "./audit.jcs.ts";

const READ_BATCH = 1_000;
const DAY_MS = 86_400_000;
const HOUR_SECONDS = 3_600;

type EventRow = typeof events.$inferSelect;

export type ChainFailure = "link" | "hash" | "count";

export interface ChainVerification {
  ok: boolean;
  from: string | null;
  to: string | null;
  daysChecked: number;
  daysUnverifiable: number;
  brokenDay: string | null;
  reason: ChainFailure | null;
}

interface DayDigest {
  count: number;
  firstEventId: string | null;
  lastEventId: string | null;
  hash: string;
}

function dayStart(day: string): Date {
  return new Date(`${day}T00:00:00.000Z`);
}

function dayOf(at: Date): string {
  return at.toISOString().slice(0, 10);
}

export function eventDigest(row: EventRow): Buffer {
  const canonical = canonicalize({
    id: row.id,
    vendorId: row.vendorId,
    productId: row.productId,
    mode: row.mode,
    at: row.at.toISOString(),
    actorType: row.actorType,
    actorId: row.actorId,
    action: row.action,
    licenseId: row.licenseId,
    customerId: row.customerId,
    resellerId: row.resellerId,
    requestId: row.requestId,
    data: row.data,
  });
  return createHash("sha256").update(canonical, "utf8").digest();
}

function afterKeyset(last: EventRow | null): SQL | undefined {
  return last ? sql`(${events.at}, ${events.id}) > (${last.at.toISOString()}::timestamptz, ${last.id})` : undefined;
}

export async function digestOfDay(
  db: Deps["db"],
  vendorId: string,
  day: string,
  prevHash: string | null,
): Promise<DayDigest> {
  const hash = createHash("sha256");
  if (prevHash !== null) {
    hash.update(Buffer.from(prevHash, "hex"));
  }
  const start = dayStart(day);
  let count = 0;
  let first: string | null = null;
  let last: EventRow | null = null;
  for (;;) {
    const rows: EventRow[] = await db
      .select()
      .from(events)
      .where(
        and(
          eq(events.vendorId, vendorId),
          gte(events.at, start),
          lt(events.at, new Date(start.getTime() + DAY_MS)),
          afterKeyset(last),
        ),
      )
      .orderBy(asc(events.at), asc(events.id))
      .limit(READ_BATCH);
    for (const row of rows) {
      hash.update(eventDigest(row));
      first ??= row.id;
      count += 1;
    }
    last = rows.at(-1) ?? last;
    if (rows.length < READ_BATCH) {
      break;
    }
  }
  return { count, firstEventId: first, lastEventId: last?.id ?? null, hash: hash.digest("hex") };
}

async function firstEventDay(db: Deps["db"], vendorId: string): Promise<string | null> {
  const [found] = await db
    .select({ at: events.at })
    .from(events)
    .where(eq(events.vendorId, vendorId))
    .orderBy(asc(events.at))
    .limit(1);
  return found ? dayOf(found.at) : null;
}

function lastClosedDay(now: Date): string {
  return dayOf(addDays(now, -2));
}

async function chainVendor(base: Deps, vendorId: string): Promise<number> {
  const deps = await withVendor(base, vendorId);
  const [settings] = await deps.db.select().from(auditSettings).where(eq(auditSettings.vendorId, vendorId));
  if (!settings?.hashChainEnabled || (await capabilityStatus(deps, "audit.advanced", vendorId)) !== "enabled") {
    return 0;
  }
  const closed = lastClosedDay(deps.now());
  let added = 0;
  for (;;) {
    const done = await deps.db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`audit_chain:${vendorId}`}))`);
      const [latest] = await tx
        .select()
        .from(auditChain)
        .where(eq(auditChain.vendorId, vendorId))
        .orderBy(sql`${auditChain.day} desc`)
        .limit(1);
      const day = latest ? dayOf(addDays(dayStart(latest.day), 1)) : await firstEventDay(tx, vendorId);
      if (day === null || day > closed) {
        return true;
      }
      const digest = await digestOfDay(tx, vendorId, day, latest?.hash ?? null);
      await tx.insert(auditChain).values({
        vendorId,
        day,
        firstEventId: digest.firstEventId,
        lastEventId: digest.lastEventId,
        count: digest.count,
        hash: digest.hash,
        prevHash: latest?.hash ?? null,
        createdAt: deps.now(),
      });
      added += 1;
      return false;
    });
    if (done) {
      return added;
    }
  }
}

export async function runChain(deps: Deps): Promise<number> {
  const rows = await deps.db.select({ id: vendors.id }).from(vendors);
  let added = 0;
  for (const { id } of rows) {
    try {
      added += await chainVendor(deps, id);
    } catch (error) {
      deps.log("audit.chain_failed", { vendorId: id, ...failureOf(error) });
    }
  }
  return added;
}

export async function verifyChain(
  deps: Deps,
  principal: Principal,
  range: { from?: string | undefined; to?: string | undefined },
): Promise<ChainVerification> {
  assertVendorWide(principal);
  const vendorId = principal.vendorId;
  const maxDays = await vendorSetting(deps.db, vendorId, "audit.chain.verifyMaxDays");
  const to = range.to ?? dayOf(deps.now());
  const from = range.from ?? dayOf(addDays(dayStart(to), 1 - maxDays));
  if ((dayStart(to).getTime() - dayStart(from).getTime()) / DAY_MS + 1 > maxDays) {
    throw new AppError("invalid_request", defineMessage("from and to: pick a range of at most {days} days"), {
      days: maxDays,
    });
  }
  const perHour = await instanceSetting(deps.db, "audit.chain.verifiesPerVendorPerHour");
  await enforceRateLimit(deps.db, `audit:verify:${vendorId}`, { max: perHour, seconds: HOUR_SECONDS }, deps.now());
  const retention = await retentionOf(deps, vendorId);
  const oldest =
    retention.purgeDays === null ? Number.POSITIVE_INFINITY : addDays(deps.now(), -retention.purgeDays).getTime();
  const rows = await deps.db
    .select()
    .from(auditChain)
    .where(and(eq(auditChain.vendorId, vendorId), gte(auditChain.day, from), sql`${auditChain.day} <= ${to}`))
    .orderBy(asc(auditChain.day));
  const [first] = rows;
  const [before] = first
    ? await deps.db
        .select({ hash: auditChain.hash })
        .from(auditChain)
        .where(and(eq(auditChain.vendorId, vendorId), sql`${auditChain.day} < ${first.day}`))
        .orderBy(sql`${auditChain.day} desc`)
        .limit(1)
    : [];
  const result: ChainVerification = {
    ok: true,
    from: first?.day ?? null,
    to: rows.at(-1)?.day ?? null,
    daysChecked: 0,
    daysUnverifiable: 0,
    brokenDay: null,
    reason: null,
  };
  let previous = before?.hash ?? null;
  for (const row of rows) {
    const failure = await failureOfDay(deps, vendorId, row, previous, oldest);
    result.daysChecked += 1;
    if (failure === "unverifiable") {
      result.daysUnverifiable += 1;
    } else if (failure !== null) {
      result.ok = false;
      result.brokenDay = row.day;
      result.reason = failure;
      break;
    }
    previous = row.hash;
  }
  if (!result.ok) {
    await deps.db.transaction((tx) =>
      recordForPrincipal(tx, principal, {
        action: "audit.chain_broken",
        vendorId,
        at: deps.now(),
        data: { day: result.brokenDay, reason: result.reason },
      }),
    );
  }
  return result;
}

async function failureOfDay(
  deps: Deps,
  vendorId: string,
  row: typeof auditChain.$inferSelect,
  previous: string | null,
  oldest: number,
): Promise<ChainFailure | "unverifiable" | null> {
  if (row.prevHash !== previous) {
    return "link";
  }
  if (dayStart(row.day).getTime() < oldest) {
    return "unverifiable";
  }
  const digest = await digestOfDay(deps.db, vendorId, row.day, row.prevHash);
  if (digest.count !== row.count) {
    return "count";
  }
  return digest.hash === row.hash ? null : "hash";
}
