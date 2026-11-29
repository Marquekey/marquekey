import { invalidConfig } from "./errors.ts";
import { decodeState, encodeState, newIdentity, type SavedState } from "./state.ts";
import { isSameRecord } from "./storage.ts";
import type { LicenseStorage, StoredLicense } from "./types.ts";

export const WRITE_ATTEMPTS = 5;

export type Build = (saved: SavedState) => SavedState | null | Promise<SavedState | null>;

export class StateStore {
  readonly #storage: LicenseStorage;
  readonly #product: string;
  readonly #identitySeed: string;
  readonly #onRebase: () => Promise<void>;
  #saved: SavedState;
  #stored: StoredLicense | null;

  constructor(
    setup: { storage: LicenseStorage; product: string; onRebase: () => Promise<void> },
    opened: { saved: SavedState; stored: StoredLicense },
  ) {
    this.#storage = setup.storage;
    this.#product = setup.product;
    this.#onRebase = setup.onRebase;
    this.#saved = opened.saved;
    this.#stored = opened.stored;
    this.#identitySeed = opened.saved.identity.seed;
  }

  get saved(): SavedState {
    return this.#saved;
  }

  subscribe(cb: () => void): (() => void) | undefined {
    return this.#storage.subscribe?.(cb);
  }

  async commit(build: Build): Promise<void> {
    for (let attempt = 1; ; attempt += 1) {
      const next = await build(this.#saved);
      if (next === null || (await this.#write(next))) {
        return;
      }
      if (attempt === WRITE_ATTEMPTS) {
        throw invalidConfig("storage");
      }
      await this.#rebase(await this.#storage.read());
    }
  }

  async reload(): Promise<void> {
    await this.#rebase(await this.#storage.read());
  }

  async catchUp(): Promise<boolean> {
    const stored = await this.#storage.read();
    if (isSameRecord(stored, this.#stored)) {
      return false;
    }
    await this.#rebase(stored);
    return true;
  }

  async #write(next: SavedState): Promise<boolean> {
    const record: StoredLicense = { version: (this.#stored?.version ?? 0) + 1, data: encodeState(next) };
    const storage = this.#storage;
    if (storage.compareAndSet === undefined) {
      await storage.write(record);
    } else if (!(await storage.compareAndSet(this.#stored, record))) {
      return false;
    }
    this.#stored = record;
    this.#saved = next;
    return true;
  }

  async #rebase(stored: StoredLicense | null): Promise<void> {
    this.#stored = stored;
    if (stored === null) {
      return;
    }
    const saved = decodeState(stored.data, this.#product);
    if (saved.identity.seed !== this.#identitySeed) {
      throw invalidConfig("storage");
    }
    this.#saved = saved;
    await this.#onRebase();
  }
}

async function storedOrCreated(storage: LicenseStorage, product: string): Promise<StoredLicense> {
  const stored = await storage.read();
  if (stored !== null) {
    return stored;
  }
  const created: SavedState = {
    product,
    identity: await newIdentity(),
    epoch: 0,
    memory: { maxIat: 0, maxIatBySub: {} },
    revocations: {},
  };
  const record: StoredLicense = { version: 1, data: encodeState(created) };
  if (storage.compareAndSet === undefined) {
    await storage.write(record);
    return record;
  }
  if (await storage.compareAndSet(null, record)) {
    return record;
  }
  const winner = await storage.read();
  if (winner === null) {
    throw invalidConfig("storage");
  }
  return winner;
}

export async function openState(
  storage: LicenseStorage,
  product: string,
): Promise<{ saved: SavedState; stored: StoredLicense }> {
  const stored = await storedOrCreated(storage, product);
  return { saved: decodeState(stored.data, product), stored };
}
