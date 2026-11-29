import { expect, test } from "bun:test";
import { type DatedPlanTerms, lowersAnyInForce, type PlanTerms, versionsStillInForce } from "./cloud-plans.contract.ts";

const NOW = new Date("2026-06-01T00:00:00Z");

const BASE: DatedPlanTerms = {
  maxActiveLicenses: 1000,
  maxProducts: 10,
  maxUsers: 5,
  maxDomains: 2,
  capabilities: ["data.portability", "usage.metering", "auth.sso"],
  limits: { "webhooks.endpoints": 10 },
  quotas: { "quotas.emailsPerMonth": 5000 },
  poweredBy: false,
  customDomains: true,
  applies: "immediate",
  effectiveFrom: new Date("2026-01-01T00:00:00Z"),
};

const inputOf = (change: Partial<PlanTerms> = {}): PlanTerms => {
  const { applies: _applies, effectiveFrom: _from, ...terms } = BASE;
  return { ...terms, ...change };
};

const lowers = (newestFirst: DatedPlanTerms[], next: PlanTerms) =>
  lowersAnyInForce(versionsStillInForce(newestFirst, NOW), next);

test("raising values or changing nothing does not lower the plan", () => {
  expect(lowers([BASE], inputOf())).toBe(false);
  expect(lowers([BASE], inputOf({ maxProducts: 20, quotas: { "quotas.emailsPerMonth": 9000 } }))).toBe(false);
});

test("lowering a maximum, a quota, a limit or a capability lowers the plan", () => {
  expect(lowers([BASE], inputOf({ maxUsers: 4 }))).toBe(true);
  expect(lowers([BASE], inputOf({ quotas: { "quotas.emailsPerMonth": 4000 } }))).toBe(true);
  expect(lowers([BASE], inputOf({ limits: { "webhooks.endpoints": 5 } }))).toBe(true);
  expect(lowers([BASE], inputOf({ limits: { "webhooks.endpoints": 10, "brands.count": 3 } }))).toBe(true);
  expect(lowers([BASE], inputOf({ capabilities: ["data.portability", "usage.metering"] }))).toBe(true);
  expect(lowers([BASE], inputOf({ poweredBy: true }))).toBe(true);
  expect(lowers([BASE], inputOf({ customDomains: false }))).toBe(true);
});

test("while a lowering still rolls out, a version that keeps it lowers the plan too", () => {
  const lowered: DatedPlanTerms = {
    ...BASE,
    maxUsers: 4,
    applies: "next_period",
    effectiveFrom: new Date("2026-05-01T00:00:00Z"),
  };
  expect(lowers([lowered, BASE], inputOf({ maxUsers: 4, maxProducts: 20 }))).toBe(true);
  expect(lowers([lowered, BASE], inputOf({ maxProducts: 20 }))).toBe(false);
});

test("a lowering older than the longest billing period no longer rolls out", () => {
  const older: DatedPlanTerms = { ...BASE, maxUsers: 50, applies: "immediate", effectiveFrom: new Date("2024-01-01") };
  const lowered: DatedPlanTerms = {
    ...BASE,
    applies: "next_period",
    effectiveFrom: new Date("2025-01-01T00:00:00Z"),
  };
  expect(versionsStillInForce([lowered, older], NOW)).toEqual([lowered]);
});

test("a version that has not started yet is replaced and does not count", () => {
  const pending: DatedPlanTerms = { ...BASE, maxUsers: 50, effectiveFrom: new Date("2026-07-01T00:00:00Z") };
  expect(versionsStillInForce([pending, BASE], NOW)).toEqual([BASE]);
  expect(lowers([pending, BASE], inputOf({ maxUsers: 6 }))).toBe(false);
});
