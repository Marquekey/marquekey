import type { PublicLicenseState } from "../guard.ts";

export type LicenseStatus = "loading" | "ready" | "error";

export interface LicenseSnapshot {
  status: LicenseStatus;
  license: PublicLicenseState | null;
}

export interface LicenseEventSource {
  addEventListener(type: string, listener: () => void): void;
  close(): void;
}

export interface LicenseStoreOptions {
  source: string;
  initial?: PublicLicenseState;
  events?: string;
  fetch?: typeof fetch;
  createEventSource?: (url: string) => LicenseEventSource;
}

export interface LicenseStore {
  subscribe(listener: () => void): () => void;
  getSnapshot(): LicenseSnapshot;
  refresh(): Promise<void>;
  start(): () => void;
}

const STATES = ["valid", "grace", "expired", "unlicensed", "paused"];
const CHANGE_EVENTS = ["message", "change"];

function isStringRecord(value: unknown, kind: "string" | "number"): boolean {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    Object.values(value).every((entry) => typeof entry === kind)
  );
}

function isNullableString(value: unknown): boolean {
  return value === null || typeof value === "string";
}

export function parsePublicState(value: unknown): PublicLicenseState | null {
  if (typeof value !== "object" || value === null) {
    return null;
  }
  const { state, features, limits, upgradeUrls, expiresAt, graceUntil } = value as Record<string, unknown>;
  const valid =
    typeof state === "string" &&
    STATES.includes(state) &&
    Array.isArray(features) &&
    features.every((feature) => typeof feature === "string") &&
    isStringRecord(limits, "number") &&
    isStringRecord(upgradeUrls, "string") &&
    isNullableString(expiresAt) &&
    isNullableString(graceUntil);
  return valid ? (value as PublicLicenseState) : null;
}

export function createLicenseStore(options: LicenseStoreOptions): LicenseStore {
  const request = options.fetch ?? ((input, init) => fetch(input, init));
  const listeners = new Set<() => void>();
  let snapshot: LicenseSnapshot =
    options.initial === undefined
      ? { status: "loading", license: null }
      : { status: "ready", license: options.initial };
  let inflight: Promise<void> | null = null;

  function publish(next: LicenseSnapshot): void {
    snapshot = next;
    for (const listener of listeners) {
      listener();
    }
  }

  async function load(): Promise<void> {
    await Promise.resolve();
    try {
      const response = await request(options.source, {
        credentials: "same-origin",
        cache: "no-store",
        headers: { Accept: "application/json" },
      });
      const license = response.ok ? parsePublicState(await response.json()) : null;
      if (license === null) {
        throw new Error("license state unavailable");
      }
      publish({ status: "ready", license });
    } catch {
      publish({ status: snapshot.license === null ? "error" : snapshot.status, license: snapshot.license });
    } finally {
      inflight = null;
    }
  }

  function refresh(): Promise<void> {
    inflight ??= load();
    return inflight;
  }

  function start(): () => void {
    const stops: (() => void)[] = [];
    void refresh();
    if (typeof window !== "undefined") {
      const onFocus = () => void refresh();
      const onVisible = () => {
        if (document.visibilityState === "visible") {
          void refresh();
        }
      };
      window.addEventListener("focus", onFocus);
      document.addEventListener("visibilitychange", onVisible);
      stops.push(
        () => window.removeEventListener("focus", onFocus),
        () => document.removeEventListener("visibilitychange", onVisible),
      );
    }
    const open =
      options.createEventSource ?? (typeof EventSource === "undefined" ? null : (url) => new EventSource(url));
    if (options.events !== undefined && open !== null) {
      const stream = open(options.events);
      for (const type of CHANGE_EVENTS) {
        stream.addEventListener(type, () => void refresh());
      }
      stops.push(() => stream.close());
    }
    return () => {
      for (const stop of stops) {
        stop();
      }
    };
  }

  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot: () => snapshot,
    refresh,
    start,
  };
}
