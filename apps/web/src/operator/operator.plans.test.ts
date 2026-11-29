import assert from "node:assert/strict";
import { test } from "node:test";
import { type CatalogPlan, lowersPlan, type PlanVersion, type PlanVersionInput } from "./operator.plans.queries.ts";

const NOW = new Date("2026-06-01T00:00:00Z");

const BASE: PlanVersion = {
  id: "cpv_1",
  maxActiveLicenses: 1000,
  maxProducts: 10,
  maxUsers: 5,
  maxDomains: 2,
  capabilities: ["data.portability"],
  limits: { "webhooks.endpoints": 10 },
  quotas: { "quotas.emailsPerMonth": 5000 },
  poweredBy: false,
  customDomains: true,
  applies: "immediate",
  effectiveFrom: "2026-01-01T00:00:00Z",
  announcedAt: null,
  isPending: false,
};

const planOf = (...versions: PlanVersion[]): CatalogPlan => ({
  id: "cpl_1",
  planKey: "growth",
  name: "Growth",
  kind: "standard",
  isPublic: true,
  isSelfService: true,
  archivedAt: null,
  vendors: 3,
  versions,
});

const inputOf = (change: Partial<PlanVersionInput> = {}): PlanVersionInput => {
  const { id: _id, applies: _applies, effectiveFrom: _from, announcedAt: _at, isPending: _pending, ...input } = BASE;
  return { ...input, ...change };
};

test("the dashboard reads the dates of the catalog and counts only the versions already in force", () => {
  const rolling: PlanVersion = {
    ...BASE,
    id: "cpv_2",
    maxUsers: 4,
    applies: "next_period",
    effectiveFrom: "2026-05-01T00:00:00Z",
  };
  const upcoming: PlanVersion = {
    ...BASE,
    id: "cpv_3",
    maxUsers: 50,
    effectiveFrom: "2026-07-01T00:00:00Z",
    isPending: true,
  };
  const plan = planOf(upcoming, rolling, BASE);
  assert.equal(lowersPlan(plan, inputOf({ maxUsers: 4 }), NOW), true);
  assert.equal(lowersPlan(plan, inputOf({ maxUsers: 5 }), NOW), false);
  assert.equal(lowersPlan(plan, inputOf({ maxUsers: 5 }), new Date("2026-04-01T00:00:00Z")), false);
  assert.equal(lowersPlan(plan, inputOf({ maxUsers: 4 }), new Date("2026-04-01T00:00:00Z")), true);
});
