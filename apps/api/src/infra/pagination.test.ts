import { expect, test } from "bun:test";
import { apiKeys } from "@marquekey/db/api-keys";
import { productMetadataSchemas } from "@marquekey/db/catalog";
import { fixtureId, seededRandom } from "@marquekey/db/testing/fixtures";
import { AppError } from "./errors.ts";
import { afterPosition, type Keyset } from "./pagination.ts";
import { type TestPrincipal, useHarness } from "./testing.ts";

const random = seededRandom("pagination");
const harness = useHarness("pagination");

const cursorOf = (key: string, id: string) => Buffer.from(JSON.stringify({ key, id })).toString("base64url");

const codeOf = (run: () => unknown) => {
  try {
    run();
  } catch (error) {
    return error instanceof AppError ? error.code : "other";
  }
  return null;
};

test("a cursor whose key does not fit the type of the sorted column is an invalid cursor, not a query error", () => {
  const byDate: Keyset = { sort: apiKeys.createdAt, id: apiKeys.id, direction: "desc" };
  const byVersion: Keyset = { sort: productMetadataSchemas.version, id: productMetadataSchemas.id, direction: "desc" };
  const at = (key: string, keyset: Keyset) => () => afterPosition({ after: { key, id: "key_1" }, limit: 10 }, keyset);
  for (const key of ["x", "", "2026-02-31T00:00:00.000Z", "2026-11-15", "1"]) {
    expect([key, codeOf(at(key, byDate))]).toEqual([key, "invalid_cursor"]);
  }
  for (const key of ["x", "1.5", "", "9".repeat(16)]) {
    expect([key, codeOf(at(key, byVersion))]).toEqual([key, "invalid_cursor"]);
  }
  expect(codeOf(at("2026-11-15T10:00:00.123Z", byDate))).toBeNull();
  expect(codeOf(at("12", byVersion))).toBeNull();
});

test("a listing sorted by a timestamp answers 400 invalid_cursor to a hand made cursor with a key that is not a date", async () => {
  const owner: TestPrincipal = { vendorId: fixtureId(random, "ven_"), mode: "test", resellerId: null };
  const response = await harness.request(owner, "GET", `/v1/api-keys?cursor=${cursorOf("x", `key_${"0".repeat(26)}`)}`);
  expect([response.status, (response.json as { code: string }).code]).toEqual([400, "invalid_cursor"]);
});
