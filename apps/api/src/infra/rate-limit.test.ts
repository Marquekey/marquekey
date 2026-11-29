import { expect, test } from "bun:test";
import { rateLimits } from "@marquekey/db/rate-limits";
import { instanceSettings } from "@marquekey/db/settings";
import { purgeRateLimits, releaseRate, reserveRate } from "./rate-limit.ts";
import { useHarness } from "./testing.ts";

const harness = useHarness("rate_limit", []);

test("a request that reads the clock late counts in the current window instead of restarting it", async () => {
  const window = { max: 3, seconds: 60 };
  const current = new Date("2026-11-04T10:01:05Z");
  const late = new Date("2026-11-04T10:00:59Z");
  const first = await reserveRate(harness.db, "test:late", window, current);
  await reserveRate(harness.db, "test:late", window, late);
  await reserveRate(harness.db, "test:late", window, current);
  const rejected = await reserveRate(harness.db, "test:late", window, current).catch((error: unknown) => error);
  expect(rejected).toMatchObject({ code: "rate_limited" });
  expect(first.start.toISOString()).toBe("2026-11-04T10:01:00.000Z");
  await releaseRate(harness.db, first);
  expect((await reserveRate(harness.db, "test:late", window, current)).start).toEqual(first.start);
});

test("the purge removes stale counters in batches of the setting, counts them and keeps the fresh and the locked ones", async () => {
  await harness.db.delete(rateLimits);
  await harness.db.insert(instanceSettings).values({ key: "rateLimit.purgeBatchSize", value: 100 });
  const now = harness.clock.now();
  const stale = new Date(now.getTime() - 48 * 3_600_000);
  await harness.db
    .insert(rateLimits)
    .values([
      ...Array.from({ length: 250 }, (_, index) => ({ key: `test:stale:${index}`, windowStart: stale, count: 1 })),
      { key: "test:locked", windowStart: stale, count: 9, lockedUntil: new Date(now.getTime() + 60_000) },
      { key: "test:fresh", windowStart: now, count: 1 },
    ]);
  expect(await purgeRateLimits({ db: harness.db, now: () => now })).toBe(250);
  const kept = await harness.db.select({ key: rateLimits.key }).from(rateLimits).orderBy(rateLimits.key);
  expect(kept.map((row) => row.key)).toEqual(["test:fresh", "test:locked"]);
});
