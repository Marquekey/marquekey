import { expect, test } from "bun:test";
import { fixtureId, seededRandom } from "@marquekey/db/testing/fixtures";
import { scopeOf } from "./context.ts";

const random = seededRandom("context");

test("a row of test, live or an environment mode narrows to its scope and a malformed mode throws", () => {
  const scope = { vendorId: fixtureId(random, "ven_"), productId: fixtureId(random, "prod_"), mode: "live" };
  const row = { ...scope, extra: true };
  expect(scopeOf(row)).toEqual({ ...scope, mode: "live" });
  expect(scopeOf({ ...scope, mode: "e_staging" })).toEqual({ ...scope, mode: "e_staging" });
  expect(() => scopeOf({ ...scope, mode: "staging" })).toThrow();
});
