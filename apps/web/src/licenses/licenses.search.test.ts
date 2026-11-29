import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { searchWith, validateLicenseSearch } from "./licenses.search.ts";

const PLAN_ID = "plan_01JC8N7QKZ5D3G6H2M4P9R1T0V";

describe("validateLicenseSearch", () => {
  test("reads the home links, whatever type the router parsed", () => {
    assert.deepEqual(validateLicenseSearch({ status: "active" }), { status: "active" });
    assert.deepEqual(validateLicenseSearch({ expiringWithinDays: 30 }), { expiringWithinDays: 30 });
    assert.deepEqual(validateLicenseSearch({ expiringWithinDays: "30" }), { expiringWithinDays: 30 });
    assert.deepEqual(validateLicenseSearch({ overLimit: true }), { overLimit: true });
    assert.deepEqual(validateLicenseSearch({ overLimit: "true" }), { overLimit: true });
    assert.deepEqual(validateLicenseSearch({ planId: PLAN_ID }), { planId: PLAN_ID });
  });

  test("drops values the list cannot filter by", () => {
    assert.deepEqual(
      validateLicenseSearch({
        status: "toString",
        expiringWithinDays: 5,
        overLimit: false,
        planId: "plan_1&status=revoked",
        q: "x",
      }),
      {},
    );
    assert.deepEqual(validateLicenseSearch({ status: ["active"], expiringWithinDays: "soon", planId: 7 }), {});
  });
});

describe("searchWith", () => {
  test("sets a filter and removes it when cleared", () => {
    const set = searchWith({ status: "active" }, "planId", PLAN_ID);
    assert.deepEqual(set, { status: "active", planId: PLAN_ID });
    assert.deepEqual(searchWith(set, "status", ""), { planId: PLAN_ID });
    assert.deepEqual(searchWith({ overLimit: true }, "overLimit", false), {});
    assert.deepEqual(searchWith({}, "expiringWithinDays", 90), { expiringWithinDays: 90 });
  });
});
