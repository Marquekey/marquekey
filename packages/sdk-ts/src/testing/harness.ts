import { afterEach, beforeEach } from "bun:test";
import { MarquekeyError } from "../errors.ts";
import { loadLicense } from "../license.ts";
import { memoryStorage } from "../storage.ts";
import type { LicenseStorage, LoadOptions } from "../types.ts";
import type { SdkWarning } from "../warnings.ts";
import { LICENSE_KEY, PRODUCT, START, startFakeServer } from "./fixtures.ts";
import type { FakeServer } from "./server.ts";

export interface SdkHarness {
  readonly server: FakeServer;
  readonly now: number;
  readonly warnings: SdkWarning[];
  advance(seconds: number): void;
  load(options?: Partial<LoadOptions>): ReturnType<typeof loadLicense>;
  activated(storage?: LicenseStorage, options?: Partial<LoadOptions>): ReturnType<typeof loadLicense>;
  saved(storage: LicenseStorage): Promise<Record<string, unknown>>;
}

export function useSdkHarness(): SdkHarness {
  let server: FakeServer | null = null;
  let now = START * 1000;
  const warnings: SdkWarning[] = [];
  const running = (): FakeServer => {
    if (server === null) {
      throw new Error("the fake server starts in beforeEach");
    }
    return server;
  };
  const harness: SdkHarness = {
    get server() {
      return running();
    },
    get now() {
      return now;
    },
    warnings,
    advance(seconds) {
      now += seconds * 1000;
    },
    load(options = {}) {
      return loadLicense(
        {
          product: PRODUCT,
          publicKey: running().publicKey,
          server: running().url,
          storage: memoryStorage(),
          autoRefresh: false,
          clock: () => now,
          onWarning: (warning) => warnings.push(warning),
          ...options,
        },
        { devRootAllowed: false },
      );
    },
    async activated(storage = memoryStorage(), options = {}) {
      const license = await harness.load({ storage, ...options });
      await license.activate(LICENSE_KEY);
      return license;
    },
    async saved(storage) {
      return JSON.parse((await storage.read())?.data ?? "{}") as Record<string, unknown>;
    },
  };
  beforeEach(async () => {
    now = START * 1000;
    warnings.length = 0;
    server = await startFakeServer(() => now);
  });
  afterEach(async () => {
    await running().close();
    server = null;
  });
  return harness;
}

export async function failureOf(run: () => Promise<unknown>): Promise<MarquekeyError> {
  try {
    await run();
  } catch (error) {
    if (error instanceof MarquekeyError) {
      return error;
    }
    throw error;
  }
  throw new Error("expected a MarquekeyError");
}

export async function copyOf(storage: LicenseStorage): Promise<LicenseStorage> {
  const copy = memoryStorage();
  const stored = await storage.read();
  if (stored !== null) {
    await copy.write(stored);
  }
  return copy;
}

export function settled(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

export async function until(condition: () => boolean): Promise<void> {
  while (!condition()) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

export function claimsOf(body: string | undefined): Record<string, unknown> {
  const { request } = JSON.parse(body ?? "{}") as { request?: string };
  const payload = request?.split(".")[1] ?? "";
  return JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as Record<string, unknown>;
}
