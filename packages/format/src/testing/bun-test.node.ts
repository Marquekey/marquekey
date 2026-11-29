import assert from "node:assert/strict";
import { test as nodeTest } from "node:test";
import { inspect, isDeepStrictEqual } from "node:util";

export { describe } from "node:test";

export function test(name: string, run: () => void | Promise<void>, timeout?: number) {
  return nodeTest(name, timeout === undefined ? {} : { timeout }, run);
}

test.skipIf = (skip: boolean) => (name: string, run: () => void | Promise<void>, timeout?: number) =>
  nodeTest(name, { skip, ...(timeout === undefined ? {} : { timeout }) }, run);

function normalize(value: unknown): unknown {
  if (ArrayBuffer.isView(value)) {
    return [...new Uint8Array(value.buffer, value.byteOffset, value.byteLength)];
  }
  if (Array.isArray(value)) {
    return value.map(normalize);
  }
  if (typeof value === "object" && value !== null) {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([, child]) => child !== undefined)
        .map(([key, child]) => [key, normalize(child)]),
    );
  }
  return value;
}

function matchers(actual: unknown, negated: boolean) {
  const check = (pass: boolean, expectation: string) => {
    assert.ok(pass !== negated, `expected ${inspect(actual)} ${negated ? "not " : ""}${expectation}`);
  };
  return {
    toBe: (expected: unknown) => check(Object.is(actual, expected), `to be ${inspect(expected)}`),
    toEqual: (expected: unknown) =>
      check(isDeepStrictEqual(normalize(actual), normalize(expected)), `to equal ${inspect(expected)}`),
    toBeGreaterThan: (expected: number) =>
      check(typeof actual === "number" && actual > expected, `to be greater than ${expected}`),
    toBeLessThan: (expected: number) =>
      check(typeof actual === "number" && actual < expected, `to be less than ${expected}`),
    toBeArray: () => check(Array.isArray(actual), "to be an array"),
    toBeUndefined: () => check(actual === undefined, "to be undefined"),
    toBeInstanceOf: (type: abstract new (...args: never[]) => unknown) =>
      check(actual instanceof type, `to be an instance of ${type.name}`),
    toContain: (item: unknown) =>
      check(
        (typeof actual === "string" && typeof item === "string" && actual.includes(item)) ||
          (Array.isArray(actual) && actual.includes(item)),
        `to contain ${inspect(item)}`,
      ),
    toHaveLength: (length: number) =>
      check((actual as { length?: unknown } | null)?.length === length, `to have length ${length}`),
    toHaveProperty: (key: string) =>
      check(typeof actual === "object" && actual !== null && key in actual, `to have property ${key}`),
  };
}

export function expect(actual: unknown) {
  return { ...matchers(actual, false), not: matchers(actual, true) };
}

export function expectTypeOf() {
  return { toEqualTypeOf: () => undefined };
}
