import { describe, expect, test } from "bun:test";
import fc from "fast-check";
import { MarquekeyError } from "./errors.ts";
import { memoryStorage } from "./storage.ts";
import { DOCUMENT_GRACE, DOCUMENT_LIFE, problem } from "./testing/fixtures.ts";
import { useSdkHarness } from "./testing/harness.ts";
import type { LicenseStorage } from "./types.ts";

const RUNS = Number(process.env.MARQUEKEY_PROPERTY_RUNS ?? 100);
const SEED =
  process.env.MARQUEKEY_PROPERTY_SEED === undefined ? {} : { seed: Number(process.env.MARQUEKEY_PROPERTY_SEED) };
const SECONDS = Number(process.env.MARQUEKEY_PROPERTY_SECONDS ?? 0);
const BUDGET =
  SECONDS > 0
    ? { numRuns: Number.MAX_SAFE_INTEGER, interruptAfterTimeLimit: SECONDS * 1000, ...SEED }
    : { numRuns: RUNS, ...SEED };
const LOAD = { timeoutMs: 200 };
const TIMEOUT_MS = (SECONDS + 30 * 60) * 1000;

const sdk = useSdkHarness();

function moved<T>(run: () => Promise<T>): Promise<T> {
  const start = sdk.now;
  return run().finally(() => sdk.advance((start - sdk.now) / 1000));
}

async function reloaded(storage: LicenseStorage) {
  return sdk.load({ storage, ...LOAD });
}

const timestampArbitrary = fc.oneof(
  fc
    .date({ min: new Date("0001-01-01T00:00:00Z"), max: new Date("9999-12-31T23:59:59Z"), noInvalidDate: true })
    .map((d) => d.toISOString()),
  fc.constantFrom("2026-10-17T00:00:00Z", "1970-01-01T00:00:00Z", "1969-12-31T23:59:59Z", "not a date", ""),
  fc.string({ maxLength: 30 }),
);

const refreshBodyArbitrary = fc.record(
  {
    serverStatus: fc.oneof(fc.constantFrom("active", "suspended", "ended", "revoked"), fc.string({ maxLength: 12 })),
    reason: fc.oneof(fc.constant(null), fc.string({ maxLength: 80 })),
    changed: fc.oneof(fc.boolean(), fc.constant("yes")),
    renewAfter: timestampArbitrary,
    serverTime: timestampArbitrary,
    serverEpoch: fc.oneof(fc.integer(), fc.double(), fc.constant(-1)),
    revocation: fc.oneof(fc.constant(""), fc.string({ maxLength: 40 })),
    bundle: fc.oneof(fc.constant(""), fc.string({ maxLength: 40 }), fc.constant("mkb1~a~b")),
  },
  { requiredKeys: [] },
);

const FAILURES = ["down", "dropped", "lost", "hangs", "429", "500", "502", "503", "truncated", "html"] as const;
type Failure = (typeof FAILURES)[number];
const failureArbitrary = fc.constantFrom(...FAILURES);
const CHECK_IN_ROUTES = ["refresh", "heartbeat", "revocations"] as const;

function cannedFor(failure: Failure) {
  if (failure === "truncated") {
    return { status: 200, body: '{"serverStatus":"act' };
  }
  if (failure === "html") {
    return { status: 502, body: "<html>bad gateway</html>" };
  }
  const status = failure === "down" ? 503 : Number(failure);
  return Number.isInteger(status) ? problem(status === 429 ? "rate_limited" : "service_unavailable", status) : null;
}

function clearFailures(): void {
  sdk.server.hangs = false;
  for (const route of CHECK_IN_ROUTES) {
    sdk.server.dropped.delete(route);
    sdk.server.lost.delete(route);
    sdk.server.canned.delete(route);
  }
}

function applyFailure(failure: Failure): void {
  clearFailures();
  sdk.server.hangs = failure === "hangs";
  const canned = cannedFor(failure);
  for (const route of CHECK_IN_ROUTES) {
    if (failure === "dropped") {
      sdk.server.dropped.add(route);
    } else if (failure === "lost") {
      sdk.server.lost.add(route);
    } else if (canned !== null) {
      sdk.server.canned.set(route, canned);
    }
  }
}

describe("properties of the SDK against what the server and the user hand it (spec Q 5.7, PRODUCT 1.2 principle 6)", () => {
  test(
    "no 200 answer to refresh takes an active valid license away, now or on the next load",
    async () => {
      await fc.assert(
        fc.asyncProperty(refreshBodyArbitrary, async (body) => {
          const storage = memoryStorage();
          const license = await sdk.activated(storage, LOAD);
          sdk.server.canned.set("refresh", { status: 200, body: JSON.stringify(body) });
          try {
            await license.refresh().catch((error: unknown) => {
              expect(error).toBeInstanceOf(MarquekeyError);
            });
            if (license.serverStatus !== "active") {
              return;
            }
            expect(license.state).toBe("valid");
            expect((await reloaded(storage)).state).toBe("valid");
          } finally {
            sdk.server.canned.delete("refresh");
          }
        }),
        BUDGET,
      );
    },
    TIMEOUT_MS,
  );

  test(
    "a well-formed active answer with any renewAfter keeps the license valid on the next load",
    async () => {
      await fc.assert(
        fc.asyncProperty(timestampArbitrary, async (renewAfter) => {
          const body = {
            serverStatus: "active",
            changed: false,
            renewAfter,
            serverTime: new Date(sdk.now).toISOString(),
          };
          const storage = memoryStorage();
          const license = await sdk.activated(storage, LOAD);
          sdk.server.canned.set("refresh", { status: 200, body: JSON.stringify(body) });
          try {
            await license.refresh().catch((error: unknown) => {
              expect(error).toBeInstanceOf(MarquekeyError);
            });
            expect(license.state).toBe("valid");
            expect((await reloaded(storage)).state).toBe("valid");
          } finally {
            sdk.server.canned.delete("refresh");
          }
        }),
        BUDGET,
      );
    },
    TIMEOUT_MS,
  );

  test(
    "installBundle with any text keeps a valid license valid, now and on the next load",
    async () => {
      const storage = memoryStorage();
      const license = await sdk.activated(storage, LOAD);
      const stored = await storage.read();
      const bundle = JSON.parse(stored?.data ?? "{}").bundle as string;
      await fc.assert(
        fc.asyncProperty(
          fc.oneof(
            fc.string({ maxLength: 400 }),
            fc.record({ at: fc.nat(), char: fc.constantFrom("A", "_", "~", ".", " ") }).map(({ at, char }) => {
              const index = at % bundle.length;
              return bundle.slice(0, index) + char + bundle.slice(index + 1);
            }),
          ),
          async (text) => {
            await license.installBundle(text).catch((error: unknown) => {
              expect(error).toBeInstanceOf(MarquekeyError);
            });
            expect(license.state).toBe("valid");
            expect((await reloaded(storage)).state).toBe("valid");
          },
        ),
        BUDGET,
      );
    },
    TIMEOUT_MS,
  );

  test(
    "usage reported by the app never blocks an offline request",
    async () => {
      await fc.assert(
        fc.asyncProperty(
          fc.dictionary(
            fc.oneof(fc.constantFrom("seats", "servers", "api.calls"), fc.string({ maxLength: 20 })),
            fc.nat(),
            {
              maxKeys: 40,
            },
          ),
          fc.constantFrom("activation" as const, "refresh" as const),
          async (usage, kind) => {
            const license = await sdk.activated(memoryStorage(), LOAD);
            license.reportUsage(usage);
            expect(typeof (await license.offlineRequest(kind))).toBe("string");
          },
        ),
        BUDGET,
      );
    },
    TIMEOUT_MS,
  );

  test(
    "no sequence of network failures leaves the license unlicensed, nor expired before exp plus grace",
    async () => {
      await fc.assert(
        fc.asyncProperty(
          fc.array(fc.record({ failure: failureArbitrary, hours: fc.integer({ min: 1, max: 24 * 12 }) }), {
            minLength: 1,
            maxLength: 8,
          }),
          async (steps) =>
            moved(async () => {
              const storage = memoryStorage();
              const license = await sdk.activated(storage, LOAD);
              const activatedAt = sdk.now / 1000;
              try {
                for (const step of steps) {
                  applyFailure(step.failure);
                  sdk.advance(step.hours * 3600);
                  await license.refresh().catch((error: unknown) => {
                    expect(error).toBeInstanceOf(MarquekeyError);
                  });
                  expect(license.state).not.toBe("unlicensed");
                  if (sdk.now / 1000 - activatedAt < DOCUMENT_LIFE + DOCUMENT_GRACE) {
                    expect(license.state).not.toBe("expired");
                  }
                  expect((await reloaded(storage)).state).toBe(license.state);
                }
              } finally {
                clearFailures();
              }
            }),
        ),
        SECONDS > 0 ? BUDGET : { numRuns: Math.max(10, Math.floor(RUNS / 4)), ...SEED },
      );
    },
    TIMEOUT_MS,
  );
});
