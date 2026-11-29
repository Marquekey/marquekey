import { beforeAll, describe, expect, test } from "bun:test";
import { createPublicKey, verify } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { FormatError } from "@marquekey/format/sign";
import {
  RequestError,
  verifyActivationRequest,
  verifyDeactivationRequest,
  verifyIssuerRequest,
  verifyRefreshRequest,
  verifyRevocationList,
  verifyTrialClaim,
  verifyTrialRequest,
} from "@marquekey/format/verify";
import fc from "fast-check";
import { loadContracts } from "./contracts.ts";
import { verifyDocument } from "./document.ts";
import { MarquekeyError } from "./errors.ts";

const VECTORS = join(import.meta.dir, "../../format/vectors/v1");
const RUNS = Number(process.env.MARQUEKEY_PROPERTY_RUNS ?? 300);
const SEED =
  process.env.MARQUEKEY_PROPERTY_SEED === undefined ? {} : { seed: Number(process.env.MARQUEKEY_PROPERTY_SEED) };
const SECONDS = Number(process.env.MARQUEKEY_PROPERTY_SECONDS ?? 0);
const BUDGET =
  SECONDS > 0
    ? { numRuns: Number.MAX_SAFE_INTEGER, interruptAfterTimeLimit: SECONDS * 1000, ...SEED }
    : { numRuns: RUNS, ...SEED };
const TIMEOUT_MS = (SECONDS + 120) * 1000;
const TOKEN_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_.~ ";
const SEPARATORS = [".", "~", "=", "+", "/", "\n", " ", "\u0000", "é"];

interface Vector {
  id: string;
  kind: string;
  build?: string;
  input: Record<string, unknown>;
  expected: { result: string };
}

async function vectorsOf(kind: string): Promise<Vector[]> {
  const index = JSON.parse(await readFile(join(VECTORS, "index.json"), "utf8")) as {
    vectors: { kind: string; file: string }[];
  };
  const vectors: Vector[] = [];
  for (const entry of index.vectors.filter((item) => item.kind === kind)) {
    const vector = JSON.parse(await readFile(join(VECTORS, entry.file), "utf8")) as Vector;
    if (vector.build === undefined) {
      vectors.push(vector);
    }
  }
  return vectors;
}

type Edit =
  | { op: "replace"; at: number; char: string }
  | { op: "insert"; at: number; text: string }
  | { op: "delete"; at: number; length: number }
  | { op: "segment"; from: number; to: number }
  | { op: "truncate"; at: number };

const editArbitrary: fc.Arbitrary<Edit> = fc.oneof(
  fc.record({ op: fc.constant("replace" as const), at: fc.nat(), char: fc.constantFrom(...TOKEN_ALPHABET) }),
  fc.record({
    op: fc.constant("insert" as const),
    at: fc.nat(),
    text: fc.oneof(fc.constantFrom(...SEPARATORS), fc.string({ maxLength: 8 })),
  }),
  fc.record({ op: fc.constant("delete" as const), at: fc.nat(), length: fc.integer({ min: 1, max: 64 }) }),
  fc.record({ op: fc.constant("segment" as const), from: fc.nat(), to: fc.nat() }),
  fc.record({ op: fc.constant("truncate" as const), at: fc.nat() }),
);

function positionIn(text: string, at: number): number {
  return text.length === 0 ? 0 : at % text.length;
}

function applyEdit(text: string, edit: Edit): string {
  switch (edit.op) {
    case "replace": {
      const at = positionIn(text, edit.at);
      return text.slice(0, at) + edit.char + text.slice(at + 1);
    }
    case "insert": {
      const at = positionIn(text, edit.at);
      return text.slice(0, at) + edit.text + text.slice(at);
    }
    case "delete": {
      const at = positionIn(text, edit.at);
      return text.slice(0, at) + text.slice(at + edit.length);
    }
    case "truncate":
      return text.slice(0, positionIn(text, edit.at));
    case "segment": {
      const separator = text.includes("~") ? "~" : ".";
      const parts = text.split(separator);
      const from = edit.from % parts.length;
      const to = edit.to % parts.length;
      const moved = [...parts];
      moved[to] = parts[from] ?? "";
      moved[from] = parts[to] ?? "";
      return moved.join(separator);
    }
  }
}

function mutated(seeds: readonly string[]): fc.Arbitrary<{ seed: number; text: string }> {
  return fc
    .record({ seed: fc.nat({ max: seeds.length - 1 }), edits: fc.array(editArbitrary, { minLength: 1, maxLength: 4 }) })
    .map(({ seed, edits }) => ({ seed, text: edits.reduce(applyEdit, seeds[seed] ?? "") }));
}

function base64urlBytes(text: string): Buffer | null {
  return /^[A-Za-z0-9_-]*$/.test(text) ? Buffer.from(text, "base64url") : null;
}

function keyOf(x: string): ReturnType<typeof createPublicKey> | null {
  try {
    return createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x }, format: "jwk" });
  } catch {
    return null;
  }
}

function stdlibVerifies(token: string, xs: readonly string[]): boolean {
  const [header, payload, signature] = token.split(".");
  const bytes = base64urlBytes(signature ?? "");
  if (header === undefined || payload === undefined || bytes === null) {
    return false;
  }
  return xs.some((x) => {
    const key = keyOf(x);
    return key !== null && verify(null, Buffer.from(`${header}.${payload}`), key, bytes);
  });
}

function payloadOf(token: string): Record<string, unknown> {
  try {
    return JSON.parse(Buffer.from(token.split(".")[1] ?? "", "base64url").toString("utf8")) as Record<string, unknown>;
  } catch {
    return {};
  }
}

function rootXs(roots: readonly string[]): string[] {
  return roots.map((root) => root.slice(-43));
}

function independentlyChained(bundle: string, roots: readonly string[]): string | null {
  const parts = bundle.trim().split("~");
  const certificate = parts[1] ?? "";
  const leaf = parts[2] ?? "";
  if (!stdlibVerifies(certificate, rootXs(roots))) {
    return "accepted a certificate that no configured root signed";
  }
  const cnf = payloadOf(certificate).cnf as { jwk?: { x?: string } } | undefined;
  if (!stdlibVerifies(leaf, [cnf?.jwk?.x ?? ""])) {
    return "accepted a document that its issuer did not sign";
  }
  return null;
}

function isVerifierFailure(error: unknown): boolean {
  return error instanceof FormatError || error instanceof RequestError;
}

beforeAll(async () => {
  await loadContracts();
});

const bundleVectors = (await vectorsOf("bundle")).filter((vector) => vector.input.leafTyp === "license+jwt");
const requestVectors = await vectorsOf("request");
const revocationVectors = await vectorsOf("revocation");

function bundleSetup(vector: Vector) {
  const input = vector.input as {
    product: string;
    roots: string[];
    instance: string;
    now: number;
    installed?: boolean;
    fromFile?: boolean;
  };
  return {
    setup: {
      product: input.product,
      roots: input.roots,
      mode: "live" as const,
      revokedIssuers: [],
      instance: input.instance,
    },
    input: {
      memory: { maxIat: 0, maxIatBySub: {} },
      revocations: {},
      now: input.now,
      installed: input.installed ?? false,
      fromFile: input.fromFile ?? false,
    },
  };
}

describe("properties of the TS verifier through the SDK (spec Q 5.7)", () => {
  const seeds = bundleVectors.map((vector) => vector.input.bundle as string);

  test(
    "a mutated bundle is rejected with a MarquekeyError or carries signatures that verify on their own",
    async () => {
      await fc.assert(
        fc.asyncProperty(mutated(seeds), fc.nat(), async ({ text }, choice) => {
          const vector = bundleVectors[choice % bundleVectors.length] as Vector;
          const { setup, input } = bundleSetup(vector);
          try {
            await verifyDocument(text, setup, input);
          } catch (error) {
            expect(error).toBeInstanceOf(MarquekeyError);
            return;
          }
          expect(independentlyChained(text, setup.roots)).toBeNull();
        }),
        BUDGET,
      );
    },
    TIMEOUT_MS,
  );

  test(
    "any string is a bundle the SDK rejects with a MarquekeyError",
    async () => {
      const vector = bundleVectors[0] as Vector;
      const { setup, input } = bundleSetup(vector);
      await fc.assert(
        fc.asyncProperty(
          fc.oneof(fc.string({ maxLength: 512 }), fc.string({ unit: "binary", maxLength: 256 }), fc.constant("mkb1~~")),
          async (text) => {
            const outcome = await verifyDocument(text, setup, input).catch((error: unknown) => error);
            expect(outcome).toBeInstanceOf(MarquekeyError);
          },
        ),
        BUDGET,
      );
    },
    TIMEOUT_MS,
  );

  test(
    "a mutated offline request verifies only with a signature of the key it carries",
    async () => {
      const verifiers: Record<string, (token: string, input: Record<string, unknown>) => Promise<unknown>> = {
        "activation-request+jwt": (token, input) =>
          verifyActivationRequest(token, {
            product: input.product as string,
            mode: input.mod as "test" | "live",
            channel: (input.channel as "network" | "file") ?? "file",
            now: input.now as number,
            seenHashes: (input.seenHashes as string[]) ?? [],
          }),
        "refresh-request+jwt": (token, input) =>
          verifyRefreshRequest(token, {
            product: input.product as string,
            channel: (input.channel as "network" | "file") ?? "file",
            now: input.now as number,
            seenHashes: (input.seenHashes as string[]) ?? [],
          }),
        "deactivation-request+jwt": (token, input) =>
          verifyDeactivationRequest(token, {
            product: input.product as string,
            channel: (input.channel as "network" | "file") ?? "file",
            now: input.now as number,
            seenHashes: (input.seenHashes as string[]) ?? [],
          }),
        "trial-request+jwt": (token, input) =>
          verifyTrialRequest(token, { product: input.product as string, now: input.now as number }),
        "trial-claim+jwt": (token, input) =>
          verifyTrialClaim(token, {
            product: input.product as string,
            now: input.now as number,
            seenHashes: (input.seenHashes as string[]) ?? [],
          }),
        "issuer-request+jwt": (token, input) =>
          verifyIssuerRequest(token, {
            product: input.product as string,
            mode: input.mod as "test" | "live",
            now: input.now as number,
            seenHashes: (input.seenHashes as string[]) ?? [],
          }),
      };
      const cases = requestVectors.filter((vector) => verifiers[vector.input.typ as string] !== undefined);
      const tokens = cases.map((vector) => vector.input.token as string);
      await fc.assert(
        fc.asyncProperty(mutated(tokens), fc.nat(), async ({ text }, choice) => {
          const vector = cases[choice % cases.length] as Vector;
          const run = verifiers[vector.input.typ as string] as (
            token: string,
            input: Record<string, unknown>,
          ) => Promise<unknown>;
          try {
            await run(text, vector.input);
          } catch (error) {
            expect(isVerifierFailure(error)).toBe(true);
            return;
          }
          const jwk = payloadOf(text).jwk as { x?: string } | undefined;
          expect(stdlibVerifies(text, [jwk?.x ?? ""])).toBe(true);
          expect(payloadOf(text).aud).toBe(vector.input.product);
        }),
        BUDGET,
      );
    },
    TIMEOUT_MS,
  );

  test(
    "a mutated revocation list is kept only when a configured root signed it",
    async () => {
      const tokens = revocationVectors.map((vector) => vector.input.token as string);
      await fc.assert(
        fc.asyncProperty(mutated(tokens), fc.nat(), async ({ text }, choice) => {
          const vector = revocationVectors[choice % revocationVectors.length] as Vector;
          const input = vector.input as { product: string; roots: string[]; mod: "test" | "live" };
          let kept: string[] = [];
          try {
            const verified = await verifyRevocationList(text, {
              product: input.product,
              roots: input.roots,
              mod: input.mod,
              revocations: {},
            });
            kept = Object.values(verified.revocations).map((stored) => stored.token);
          } catch (error) {
            expect(isVerifierFailure(error)).toBe(true);
            return;
          }
          if (kept.includes(text)) {
            expect(stdlibVerifies(text, rootXs(input.roots))).toBe(true);
          }
        }),
        BUDGET,
      );
    },
    TIMEOUT_MS,
  );
});
