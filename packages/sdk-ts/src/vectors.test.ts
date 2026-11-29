import { beforeAll, describe, expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { type ExpiredReason, VERIFIER_TO_SDK, type VerifierError } from "@marquekey/format/verifier-errors";
import { type DocumentMemory, type StoredRevocations, verifyBundle } from "@marquekey/format/verify";
import { loadContracts } from "./contracts.ts";
import { stateAt, type Verified, verifyDocument } from "./document.ts";
import { MarquekeyError } from "./errors.ts";

const VECTORS = join(import.meta.dir, "../../format/vectors/v1");
const ROLLBACK = 86_400 + 300;

beforeAll(async () => {
  await loadContracts();
});

interface BundleVector {
  id: string;
  build?: "dev-root";
  input: {
    bundle: string;
    product: string;
    roots: string[];
    instance?: string;
    devRoot?: string;
    now: number;
    leafTyp: string;
    revokedIssuers?: string[];
    installed?: boolean;
    fromFile?: boolean;
    state?: DocumentMemory & { revocations?: StoredRevocations };
  };
  expected: {
    result: "valid" | "grace" | "expired" | "error";
    code?: VerifierError;
    cause?: string;
    reason?: ExpiredReason;
    features?: string[];
    limits?: Record<string, number>;
  };
}

async function licenseVectors(): Promise<BundleVector[]> {
  const index = JSON.parse(await readFile(join(VECTORS, "index.json"), "utf8")) as {
    vectors: { kind: string; file: string }[];
  };
  const vectors: BundleVector[] = [];
  for (const entry of index.vectors.filter((vector) => vector.kind === "bundle")) {
    const vector = JSON.parse(await readFile(join(VECTORS, entry.file), "utf8")) as BundleVector;
    if (vector.input.leafTyp === "license+jwt" && vector.build !== "dev-root") {
      vectors.push(vector);
    }
  }
  return vectors;
}

function sdkRun(vector: BundleVector, now: number, installed: boolean): Promise<Verified> {
  const { input } = vector;
  const { revocations = {}, ...memory } = input.state ?? { maxIat: 0, maxIatBySub: {} };
  return verifyDocument(
    input.bundle,
    {
      product: input.product,
      roots: input.roots,
      mode: "live",
      revokedIssuers: input.revokedIssuers ?? [],
      instance: input.instance as string,
      ...(input.devRoot === undefined ? {} : { devRoot: input.devRoot }),
    },
    { memory, revocations, now, installed, fromFile: input.fromFile ?? false },
  );
}

function expectedError(expected: BundleVector["expected"]) {
  const code = VERIFIER_TO_SDK[expected.code as VerifierError];
  if (expected.cause !== undefined) {
    return { code, cause: expected.cause };
  }
  return code === "invalid_document" ? { code, cause: expected.code } : { code };
}

const vectors = await licenseVectors();

describe("spec F license vectors through the SDK adapter (F 4.12 and 5.9)", () => {
  test("every license vector of the default build is covered", () => {
    expect(vectors.length).toBeGreaterThan(100);
  });

  for (const vector of vectors) {
    test(vector.id, async () => {
      const { input, expected } = vector;
      if (input.instance === undefined) {
        expect(expected.result).toBe("error");
        return;
      }
      const outcome = await sdkRun(vector, input.now, input.installed ?? false).catch((error: unknown) => error);
      if (expected.result === "error") {
        expect(outcome).toBeInstanceOf(MarquekeyError);
        const error = outcome as MarquekeyError;
        const actual: Record<string, unknown> = {
          code: error.code,
          ...(error.cause === undefined ? {} : { cause: error.cause }),
        };
        expect(actual).toEqual(expectedError(expected));
        return;
      }
      const verified = outcome as Verified;
      const reason = expected.reason === undefined ? null : VERIFIER_TO_SDK[expected.reason];
      expect(stateAt(verified, input.now)).toEqual({ state: expected.result, reason });
      expect([...verified.features].sort()).toEqual([...(expected.features ?? [])].sort());
      expect(verified.limits).toEqual(expected.limits ?? {});
    });
  }
});

describe("the live state of a stored document matches the verifier at every boundary (F 5.2)", () => {
  for (const vector of vectors.filter((candidate) => candidate.expected.result !== "error")) {
    test(vector.id, async () => {
      const verified = await sdkRun(vector, vector.input.now, vector.input.installed ?? false);
      const { exp } = verified.claims;
      const { maxIat, maxSeenNow = 0 } = verified.memory;
      const clockMark = Math.max(maxIat, maxSeenNow, verified.claims.iat);
      const boundaries = [exp, verified.graceUntil, verified.issuerGraceUntil, clockMark - ROLLBACK];
      const times = boundaries.flatMap((time) => [time - 1, time, time + 1]).filter((time) => time >= 0);
      const { memory, revocations } = verified.stored;
      for (const now of [vector.input.now, ...times]) {
        const truth = await verifyBundle(vector.input.bundle, {
          product: vector.input.product,
          roots: vector.input.roots,
          instance: vector.input.instance as string,
          revokedIssuers: vector.input.revokedIssuers ?? [],
          memory,
          revocations,
          now,
          installed: true,
        });
        const reason = truth.state.result === "expired" ? VERIFIER_TO_SDK[truth.state.reason] : null;
        expect({ now, ...stateAt(verified, now) }).toEqual({ now, state: truth.state.result, reason });
      }
    });
  }
});
