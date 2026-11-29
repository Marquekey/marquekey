import assert from "node:assert/strict";
import { test } from "node:test";
import { gateView, lockAudience } from "./capabilities.gate-state.ts";
import type { CapabilityState } from "./capabilities.queries.ts";

function state(overrides: Partial<CapabilityState>): CapabilityState {
  return {
    capability: "auth.sso",
    tier: "enterprise",
    scope: "vendor",
    status: "locked",
    limitKey: "sso.users",
    limit: null,
    ...overrides,
  };
}

test("an enabled capability shows its children as they are", () => {
  assert.equal(gateView({ state: state({ status: "enabled" }), hasData: true, isManaging: false }), "open");
});

test("a locked capability without data shows the overlay over the empty screen", () => {
  assert.equal(gateView({ state: state({}), hasData: false, isManaging: false }), "overlay");
});

test("a locked capability with data offers Manage what exists, then the read-only screen", () => {
  assert.equal(gateView({ state: state({}), hasData: true, isManaging: false }), "overlay_manage");
  assert.equal(gateView({ state: state({}), hasData: true, isManaging: true }), "readonly");
});

test("a capability that has not loaded shows nothing", () => {
  assert.equal(gateView({ state: undefined, hasData: true, isManaging: false }), "hidden");
});

test("the card follows the license for the operator and sends everyone else to the operator", () => {
  assert.equal(lockAudience({ isOperator: true, licenseState: "unlicensed" }), "add_license");
  assert.equal(lockAudience({ isOperator: true, licenseState: "valid" }), "missing_feature");
  assert.equal(lockAudience({ isOperator: true, licenseState: "grace" }), "missing_feature");
  assert.equal(lockAudience({ isOperator: true, licenseState: "expired" }), "expired");
  assert.equal(lockAudience({ isOperator: false, licenseState: "unlicensed" }), "ask_owner");
});
