import { loadContracts } from "./contracts.ts";
import { invalidConfig, type MarquekeyError } from "./errors.ts";
import type { LicenseStorage, StoredLicense } from "./types.ts";

const FILE_NAME = "license.json";
const DEFAULT_DIR = ".marquekey";
const UNSAFE_PATH_CHARACTERS = /[^A-Za-z0-9_-]/g;

async function storageFailure(cause?: unknown): Promise<MarquekeyError> {
  await loadContracts();
  return invalidConfig("storage", cause);
}

async function storedOf(value: unknown): Promise<StoredLicense> {
  const record = value as Partial<StoredLicense> | null;
  if (typeof record?.version !== "number" || !Number.isSafeInteger(record.version) || typeof record.data !== "string") {
    throw await storageFailure();
  }
  return { version: record.version, data: record.data };
}

function isMissingFile(error: unknown): boolean {
  return (error as { code?: unknown } | null)?.code === "ENOENT";
}

export function hasFileSystem(): boolean {
  return typeof globalThis.process?.versions?.node === "string" || "Deno" in globalThis;
}

interface CwdSource {
  process?: { cwd?: () => string };
  Deno?: { cwd?: () => string };
}

function workingDirectory(): string | undefined {
  const source = globalThis as CwdSource;
  return source.process?.cwd?.() ?? source.Deno?.cwd?.();
}

export function absoluteOf(dir: string): string {
  const trimmed = dir.replace(/[\\/]+$/, "") || "/";
  if (/^([A-Za-z]:)?[\\/]/.test(trimmed)) {
    return trimmed;
  }
  const cwd = workingDirectory();
  return cwd === undefined ? trimmed : `${cwd.replace(/[\\/]+$/, "")}/${trimmed}`;
}

export function isSameRecord(a: StoredLicense | null, b: StoredLicense | null): boolean {
  return a === b || (a !== null && b !== null && a.version === b.version && a.data === b.data);
}

export function memoryStorage(): LicenseStorage {
  let current: StoredLicense | null = null;
  const listeners = new Set<(next: StoredLicense | null) => void>();
  const publish = (next: StoredLicense) => {
    for (const listener of listeners) {
      queueMicrotask(() => listener(next));
    }
  };
  return {
    read: async () => current,
    write: async (next) => {
      current = await storedOf(next);
      publish(current);
    },
    compareAndSet: async (prev, next) => {
      const stored = await storedOf(next);
      if (!isSameRecord(prev, current)) {
        return false;
      }
      current = stored;
      publish(stored);
      return true;
    },
    subscribe: (cb) => {
      listeners.add(cb);
      return () => {
        listeners.delete(cb);
      };
    },
  };
}

export async function syncDirectory(dir: string): Promise<void> {
  const { open } = await import("node:fs/promises");
  const handle = await open(dir, "r").catch(() => null);
  if (handle === null) {
    return;
  }
  await handle.sync().catch(() => undefined);
  await handle.close().catch(() => undefined);
}

export function temporaryPathOf(path: string): string {
  const suffix = [...crypto.getRandomValues(new Uint8Array(8))].map((byte) => byte.toString(16)).join("");
  return `${path}.${suffix}.tmp`;
}

export function fileStorage(dir: string): LicenseStorage {
  const isUsable = typeof dir === "string" && dir !== "" && hasFileSystem();
  const base = isUsable ? absoluteOf(dir) : "";
  const path = `${base}/${FILE_NAME}`;
  return {
    read: async () => {
      if (!isUsable) {
        throw await storageFailure();
      }
      const { readFile } = await import("node:fs/promises");
      const text = await readFile(path, "utf8").catch((error: unknown) => {
        if (isMissingFile(error)) {
          return null;
        }
        throw error;
      });
      if (text === null) {
        return null;
      }
      let value: unknown;
      try {
        value = JSON.parse(text);
      } catch (error) {
        throw await storageFailure(error);
      }
      return storedOf(value);
    },
    write: async (next) => {
      if (!isUsable) {
        throw await storageFailure();
      }
      const { mkdir, open, rename, rm } = await import("node:fs/promises");
      const stored = await storedOf(next);
      await mkdir(base, { recursive: true, mode: 0o700 });
      const temporary = temporaryPathOf(path);
      const file = await open(temporary, "wx", 0o600);
      try {
        try {
          await file.writeFile(JSON.stringify(stored));
          await file.sync();
        } finally {
          await file.close();
        }
        await rename(temporary, path);
      } catch (error) {
        await rm(temporary, { force: true }).catch(() => undefined);
        throw error;
      }
      await syncDirectory(base);
    },
  };
}

export function defaultStorage(product: string): LicenseStorage {
  return hasFileSystem()
    ? fileStorage(`${DEFAULT_DIR}/${product.replace(UNSAFE_PATH_CHARACTERS, "_")}`)
    : memoryStorage();
}
