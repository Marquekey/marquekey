import { defineMessage } from "@marquekey/i18n";
import { SETTINGS } from "@marquekey/platform/settings";
import type { MiddlewareHandler } from "hono";
import type { AppEnv, Deps } from "./context.ts";
import { AppError, failureOf } from "./errors.ts";
import { problem } from "./http.ts";
import { readSettings } from "./settings.ts";

const GATED_PATH = /^\/v1\/(instance|public)\//;
const LIMIT_KEYS = ["instanceChannel.inFlightPerProcess", "instanceChannel.queueMilliseconds"] as const;
const LIMITS_REFRESH_MS = 10_000;
const BUSY_RETRY_AFTER_SECONDS = 1;

interface Waiter {
  admit: () => void;
  timer: ReturnType<typeof setTimeout>;
}

const busy = () =>
  new AppError(
    "service_unavailable",
    defineMessage("the server is busy right now; try again in a moment"),
    {},
    { retryAfter: BUSY_RETRY_AFTER_SECONDS },
  );

export function assertClientWaiting(signal: AbortSignal | undefined) {
  if (signal?.aborted) {
    throw busy();
  }
}

export function admissionGate(deps: Pick<Deps, "db" | "log">): MiddlewareHandler<AppEnv> {
  const limits = {
    inFlight: SETTINGS["instanceChannel.inFlightPerProcess"].default as number,
    queueMs: SETTINGS["instanceChannel.queueMilliseconds"].default as number,
  };
  let readAt: number | null = null;
  let isRead = false;
  let reading: Promise<void> | null = null;
  let active = 0;
  const waiting: Waiter[] = [];

  const refresh = () => {
    const now = performance.now();
    if (reading === null && (readAt === null || now - readAt >= LIMITS_REFRESH_MS)) {
      readAt = now;
      reading = readSettings(deps.db, LIMIT_KEYS)
        .then((read) => {
          limits.inFlight = read["instanceChannel.inFlightPerProcess"];
          limits.queueMs = read["instanceChannel.queueMilliseconds"];
          admitWaiting();
        })
        .catch((error: unknown) => deps.log("admission.limitsUnread", failureOf(error)))
        .finally(() => {
          reading = null;
          isRead = true;
        });
    }
    return reading;
  };

  const admitWaiting = () => {
    while (active < limits.inFlight && waiting.length > 0) {
      const next = waiting.shift();
      if (next) {
        clearTimeout(next.timer);
        active += 1;
        next.admit();
      }
    }
  };

  const release = () => {
    active -= 1;
    admitWaiting();
  };

  const acquire = (signal: AbortSignal): Promise<boolean> => {
    if (active < limits.inFlight && waiting.length === 0) {
      active += 1;
      return Promise.resolve(true);
    }
    if (limits.queueMs === 0 || signal.aborted) {
      return Promise.resolve(false);
    }
    return new Promise<boolean>((resolve) => {
      const leave = () => {
        const index = waiting.indexOf(waiter);
        if (index >= 0) {
          waiting.splice(index, 1);
          clearTimeout(waiter.timer);
          resolve(false);
        }
      };
      const waiter: Waiter = {
        admit: () => {
          signal.removeEventListener("abort", leave);
          resolve(true);
        },
        timer: setTimeout(leave, limits.queueMs),
      };
      signal.addEventListener("abort", leave, { once: true });
      waiting.push(waiter);
    });
  };

  return async (c, next) => {
    if (!GATED_PATH.test(c.req.path)) {
      return next();
    }
    const pending = refresh();
    if (!isRead && pending !== null) {
      await pending;
    }
    const signal = c.req.raw.signal;
    if (!(await acquire(signal))) {
      return problem(c, busy());
    }
    try {
      if (signal.aborted) {
        return problem(c, busy());
      }
      await next();
    } finally {
      release();
    }
  };
}
