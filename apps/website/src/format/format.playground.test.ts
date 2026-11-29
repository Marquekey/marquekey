import { afterEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { decodeBundle, runPlaygroundVector } from "./format.playground.ts";
import { playgroundChoices } from "./format.vectors.ts";

const originalFetch = globalThis.fetch;
const requests: string[] = [];

afterEach(() => {
  globalThis.fetch = originalFetch;
  requests.length = 0;
});

describe("the playground verifier", () => {
  for (const choice of playgroundChoices) {
    test(`${choice.vector.id} gives the result the conformance vector expects, with no request`, async () => {
      globalThis.fetch = ((input: unknown) => {
        requests.push(String(input));
        throw new Error("network is not allowed");
      }) as unknown as typeof fetch;
      const outcome = await runPlaygroundVector(choice.vector);
      const expected = choice.vector.expected;
      expect(outcome.result).toBe(expected.result);
      expect(outcome.reason).toBe(expected.reason ?? null);
      expect(outcome.code).toBe(expected.code ?? null);
      expect(requests).toEqual([]);
    });
  }

  test("decodes the certificate and the license of a bundle", () => {
    const decoded = decodeBundle(playgroundChoices[0].vector.input.bundle);
    expect(decoded?.license).toMatchObject({ aud: "prod_vectors", mod: "live" });
    expect(decoded?.certificate).toMatchObject({ cap: ["license.issue"] });
  });
});

describe("the playground in a browser without ML-DSA-65 in WebCrypto (PQ test 18)", () => {
  test("verifies every vector with the noble adapter of the browser variant and gets what the vector expects", () => {
    const run = spawnSync(
      process.execPath,
      ["--conditions=browser", join(import.meta.dirname, "../../tools/playground-noble.ts")],
      { encoding: "utf8" },
    );
    expect(run.status).toBe(0);
    const outcomes = JSON.parse(run.stdout) as {
      id: string;
      result: string;
      reason: string | null;
      code: string | null;
    }[];
    expect(outcomes).toEqual(
      playgroundChoices.map(({ vector }) => ({
        id: vector.id,
        result: vector.expected.result,
        reason: vector.expected.reason ?? null,
        code: vector.expected.code ?? null,
      })),
    );
  }, 60_000);
});
