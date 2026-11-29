import { afterEach, describe, expect, test } from "bun:test";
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
