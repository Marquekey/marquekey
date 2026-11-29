import assert from "node:assert/strict";
import { test } from "node:test";
import { changeEffectOf, type PurchasablePlan } from "./billing.queries.ts";

const planOf = (id: string, monthly: number, yearly: number): PurchasablePlan => ({
  id,
  planKey: id,
  name: id,
  supportLevel: "email",
  sla: "none",
  limits: { activeLicenses: 100, products: 1, users: 1, domains: 0 },
  hasCustomDomains: false,
  hasPoweredBy: true,
  prices: [
    { interval: "month", amount: monthly },
    { interval: "year", amount: yearly },
  ],
});

const STARTER = planOf("starter", 2900, 29000);
const GROWTH = planOf("growth", 9900, 99000);

const paying = (amount: number, interval: "month" | "year") => ({ amount, interval });

test("in the interval of the subscription a larger price is charged now and a smaller one leaves credit", () => {
  assert.equal(changeEffectOf(paying(2900, "month"), GROWTH, "month"), "charge");
  assert.equal(changeEffectOf(paying(29_000, "year"), GROWTH, "year"), "charge");
  assert.equal(changeEffectOf(paying(9900, "month"), STARTER, "month"), "credit");
  assert.equal(changeEffectOf(paying(9900, "month"), planOf("growth-plus", 9900, 99_000), "month"), "same");
});

test("the price the vendor pays decides, not the list price of the current plan", () => {
  assert.equal(changeEffectOf(paying(1900, "month"), STARTER, "month"), "charge");
});

test("another interval restarts the period, even towards a smaller total", () => {
  assert.equal(changeEffectOf(paying(29_000, "year"), GROWTH, "month"), "restart");
  assert.equal(changeEffectOf(paying(2900, "month"), GROWTH, "year"), "restart");
});

test("without the price of the subscription or of the new plan the dialog only asks", () => {
  assert.equal(changeEffectOf(null, GROWTH, "month"), "same");
  assert.equal(changeEffectOf(paying(2900, "month"), { ...GROWTH, prices: [] }, "month"), "same");
});
