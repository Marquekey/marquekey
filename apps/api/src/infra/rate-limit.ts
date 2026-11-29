import type { Db, Tx } from "@marquekey/db";
import { rateLimits } from "@marquekey/db/rate-limits";
import { defineMessage } from "@marquekey/i18n";
import { addHours, addSeconds } from "@marquekey/platform/time";
import { and, eq, gt, isNull, lt, or, sql } from "drizzle-orm";
import { inBatches } from "./batches.ts";
import { AppError } from "./errors.ts";
import { instanceSetting, readSettings } from "./settings.ts";

export interface RateWindow {
  max: number;
  seconds: number;
}

export interface Lockout extends RateWindow {
  lockSeconds: number;
}

function windowStart(now: Date, seconds: number): Date {
  const ms = seconds * 1000;
  return new Date(Math.floor(now.getTime() / ms) * ms);
}

async function increment(
  db: Db | Tx,
  key: string,
  seconds: number,
  now: Date,
): Promise<{ count: number; start: Date }> {
  const start = windowStart(now, seconds);
  const [row] = await db
    .insert(rateLimits)
    .values({ key, windowStart: start, count: 1 })
    .onConflictDoUpdate({
      target: rateLimits.key,
      set: {
        count: sql`case when excluded.window_start > ${rateLimits.windowStart} then 1 else ${rateLimits.count} + 1 end`,
        windowStart: sql`greatest(${rateLimits.windowStart}, excluded.window_start)`,
      },
    })
    .returning({ count: rateLimits.count, start: rateLimits.windowStart });
  return { count: row?.count ?? 1, start: row?.start ?? start };
}

const SIMULATOR_BUCKET = /:simulator:sim_[0-9A-Z]{26}$/;

export async function takeRate(db: Db | Tx, key: string, window: RateWindow, now: Date): Promise<number | null> {
  const limit = SIMULATOR_BUCKET.test(key)
    ? { ...window, max: await instanceSetting(db, "simulator.rateLimitMax") }
    : window;
  const { count, start } = await increment(db, key, limit.seconds, now);
  if (count <= limit.max) {
    return null;
  }
  return Math.ceil((start.getTime() + limit.seconds * 1000 - now.getTime()) / 1000);
}

function rateLimited(retryAfter: number) {
  return new AppError("rate_limited", defineMessage("too many requests, try again later"), {}, { retryAfter });
}

export async function enforceRateLimit(db: Db | Tx, key: string, window: RateWindow, now: Date) {
  const retryAfter = await takeRate(db, key, window, now);
  if (retryAfter === null) {
    return;
  }
  throw rateLimited(retryAfter);
}

export interface RateSlot {
  key: string;
  start: Date;
}

export async function releaseRate(db: Db, slot: RateSlot) {
  await db
    .update(rateLimits)
    .set({ count: sql`${rateLimits.count} - 1` })
    .where(and(eq(rateLimits.key, slot.key), eq(rateLimits.windowStart, slot.start), gt(rateLimits.count, 0)));
}

export async function reserveRate(db: Db, key: string, window: RateWindow, now: Date): Promise<RateSlot> {
  const { count, start } = await increment(db, key, window.seconds, now);
  if (count <= window.max) {
    return { key, start };
  }
  await releaseRate(db, { key, start });
  throw rateLimited(Math.ceil((start.getTime() + window.seconds * 1000 - now.getTime()) / 1000));
}

export async function assertNotLocked(db: Db, key: string, now: Date) {
  const [row] = await db
    .select({ lockedUntil: rateLimits.lockedUntil })
    .from(rateLimits)
    .where(and(eq(rateLimits.key, key), gt(rateLimits.lockedUntil, now)));
  if (!row?.lockedUntil) {
    return;
  }
  const retryAfter = Math.ceil((row.lockedUntil.getTime() - now.getTime()) / 1000);
  throw new AppError("rate_limited", defineMessage("too many failed attempts, try again later"), {}, { retryAfter });
}

export async function countFailure(db: Db, key: string, lock: Lockout, now: Date): Promise<Date | null> {
  const { count } = await increment(db, key, lock.seconds, now);
  if (count < lock.max) {
    return null;
  }
  const lockedUntil = addSeconds(now, lock.lockSeconds);
  await db.update(rateLimits).set({ lockedUntil }).where(eq(rateLimits.key, key));
  return count === lock.max ? lockedUntil : null;
}

export async function lockoutPolicy(db: Db): Promise<Lockout> {
  const settings = await readSettings(db, ["auth.lockoutAttempts", "auth.lockoutMinutes"]);
  const seconds = settings["auth.lockoutMinutes"] * 60;
  return { max: settings["auth.lockoutAttempts"], seconds, lockSeconds: seconds };
}

export async function perMinute(db: Db, key: Parameters<typeof instanceSetting>[1]): Promise<RateWindow> {
  return { max: Number(await instanceSetting(db, key)), seconds: 60 };
}

export async function purgeRateLimits(deps: { db: Db; now: () => Date }): Promise<number> {
  const now = deps.now();
  const settings = await readSettings(deps.db, ["rateLimit.retentionHours", "rateLimit.purgeBatchSize"]);
  const batch = settings["rateLimit.purgeBatchSize"];
  const stale = and(
    lt(rateLimits.windowStart, addHours(now, -settings["rateLimit.retentionHours"])),
    or(isNull(rateLimits.lockedUntil), lt(rateLimits.lockedUntil, now)),
  );
  return inBatches(batch, async () => {
    const [row] = await deps.db.execute<{ removed: number }>(
      sql`with removed as (
        delete from ${rateLimits} where ${rateLimits.key} = any(array(select ${rateLimits.key} from ${rateLimits} where ${stale} limit ${batch}))
        returning 1
      ) select count(*)::int as removed from removed`,
    );
    return row?.removed ?? 0;
  });
}
