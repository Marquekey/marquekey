import assert from "node:assert/strict";
import { test } from "node:test";
import "../infra/testing.tsx";

const { bulkActionOf, bulkSelectionOf, missingText, progressText } = await import("./licenses.bulk.model.ts");
const { NO_FILTERS } = await import("./licenses.queries.ts");

const EMPTY = { type: "addFeatures" as const, features: [], limits: {}, removedLimits: [], planId: "" };

test("a checked selection wins over the filters", () => {
  const result = bulkSelectionOf("prod_1", { ...NO_FILTERS, status: "active", q: "acme" }, ["lic_1", "lic_2"]);
  assert.deepEqual(result.selection, { productId: "prod_1", licenseIds: ["lic_1", "lic_2"] });
  assert.deepEqual(result.unsupported, []);
});

test("the filter selection carries plan and status and flags what the API cannot filter", () => {
  const result = bulkSelectionOf(
    "prod_1",
    { ...NO_FILTERS, planId: "plan_1", status: "active", q: "acme", overLimit: true },
    [],
  );
  assert.deepEqual(result.selection, { productId: "prod_1", planId: "plan_1", status: "active" });
  assert.deepEqual(result.unsupported, ["search", "overLimit"]);
  assert.equal(result.isFilterOnly, true);
});

test("an action needs its inputs before it can be previewed", () => {
  assert.equal(bulkActionOf(EMPTY), null);
  assert.deepEqual(bulkActionOf({ ...EMPTY, features: ["sso"] }), { type: "addFeatures", features: ["sso"] });
  assert.deepEqual(bulkActionOf({ ...EMPTY, type: "setLimits", limits: { seats: "10", nodes: "" } }), {
    type: "setLimits",
    limits: { seats: 10 },
  });
  assert.equal(bulkActionOf({ ...EMPTY, type: "setLimits", limits: { seats: "10", bad: "1,000" } }), null);
  assert.equal(bulkActionOf({ ...EMPTY, type: "changePlan" }), null);
  assert.deepEqual(bulkActionOf({ ...EMPTY, type: "suspend" }), { type: "suspend" });
});

test("the counts in the bulk texts agree with their number", () => {
  assert.equal(missingText(1), "1 selected license was not found.");
  assert.equal(missingText(3), "3 selected licenses were not found.");
  assert.equal(progressText(0, 1), "Applying: 0 of 1 license.");
  assert.equal(progressText(2, 5), "Applying: 2 of 5 licenses.");
});
