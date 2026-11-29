import { describe, expect, test } from "bun:test";
import {
  COMPOSITE_LENGTHS,
  generateSigningKey,
  publicKeyFromJwk,
  publicKeyOf,
  thumbprint,
} from "@marquekey/format/sign";
import { claimsOf, failureOf, useSdkHarness } from "./testing/harness.ts";
import type { LicenseStorage, StoredLicense } from "./types.ts";

const sdk = useSdkHarness();

function casStorage(): LicenseStorage & { writes: number } {
  let current: StoredLicense | null = null;
  const storage = {
    writes: 0,
    read: async () => current,
    write: async (next: StoredLicense) => {
      storage.writes++;
      current = next;
    },
    compareAndSet: async (prev: StoredLicense | null, next: StoredLicense) => {
      if ((current?.version ?? null) !== (prev?.version ?? null)) {
        return false;
      }
      storage.writes++;
      current = next;
      return true;
    },
  };
  return storage;
}

async function withIdentity(storage: LicenseStorage, identity: unknown): Promise<void> {
  const stored = await storage.read();
  const state = JSON.parse(stored?.data ?? "{}") as Record<string, unknown>;
  await storage.write({ version: (stored?.version ?? 0) + 1, data: JSON.stringify({ ...state, identity }) });
}

async function jktOf(seed: string): Promise<string> {
  return thumbprint(publicKeyFromJwk({ kty: "AKP", alg: "mldsa65-ed25519", pub: await publicKeyOf(seed) }));
}

describe("the instance identity is a composite seed (PQ 8, test 19)", () => {
  test("the state keeps only the seed and the activation carries the public key derived from it", async () => {
    const storage = casStorage();
    const license = await sdk.activated(storage);
    const { identity } = (await sdk.saved(storage)) as { identity: { seed: string } };
    expect(Object.keys(identity)).toEqual(["seed"]);
    expect(identity.seed).toHaveLength(COMPOSITE_LENGTHS.seed);
    const { jwk } = claimsOf(sdk.server.received("activate")[0]?.body) as { jwk: Record<string, string> };
    expect(jwk).toEqual({ kty: "AKP", alg: "mldsa65-ed25519", pub: await publicKeyOf(identity.seed) });
    expect(license.instance.id).toBe(await jktOf(identity.seed));
    license.close();
  });

  test("a public key stored next to the seed is ignored and recomputed, also through compareAndSet", async () => {
    const storage = casStorage();
    const first = await sdk.activated(storage);
    first.close();
    const { identity } = (await sdk.saved(storage)) as { identity: { seed: string } };
    const other = await generateSigningKey();
    await withIdentity(storage, { seed: identity.seed, pub: other.publicKey });
    const replica = await sdk.load({ storage });
    expect(replica.instance.id).toBe(await jktOf(identity.seed));
    expect(replica.state).toBe("valid");
    await replica.setServer("https://licenses.acme.test");
    const saved = (await sdk.saved(storage)) as { identity: Record<string, unknown> };
    expect(saved.identity).toEqual({ seed: identity.seed });
    replica.close();
  });

  test("a state with another identity shape is invalid_config storage and is not overwritten", async () => {
    for (const identity of [{ x: "a".repeat(43), d: "b".repeat(43) }, { seed: "c".repeat(43) }, {}]) {
      const storage = casStorage();
      (await sdk.activated(storage)).close();
      await withIdentity(storage, identity);
      const before = await storage.read();
      const writes = storage.writes;
      const error = await failureOf(() => sdk.load({ storage }));
      expect(error.code).toBe("invalid_config");
      expect(error.message).toContain("storage");
      expect(await storage.read()).toEqual(before);
      expect(storage.writes).toBe(writes);
    }
  });
});
