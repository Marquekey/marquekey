import { expect, test } from "bun:test";
import { isInvoicedNow, planChangeEffectOf } from "./cloud-billing.contract.ts";

test("in the same interval a larger price is charged now, a smaller one is credit and an equal one is the same", () => {
  expect(planChangeEffectOf({ amount: 2900, interval: "month" }, { amount: 9900, interval: "month" })).toBe("charge");
  expect(planChangeEffectOf({ amount: 99_000, interval: "year" }, { amount: 29_000, interval: "year" })).toBe("credit");
  expect(planChangeEffectOf({ amount: 9900, interval: "month" }, { amount: 9900, interval: "month" })).toBe("same");
});

test("another interval restarts the period whatever the amounts", () => {
  expect(planChangeEffectOf({ amount: 29_000, interval: "year" }, { amount: 9900, interval: "month" })).toBe("restart");
  expect(planChangeEffectOf({ amount: 2900, interval: "month" }, { amount: 99_000, interval: "year" })).toBe("restart");
  expect(planChangeEffectOf({ amount: 9900, interval: "month" }, { amount: 9900, interval: "year" })).toBe("restart");
});

test("without the current price the change is the same", () => {
  expect(planChangeEffectOf(null, { amount: 9900, interval: "month" })).toBe("same");
});

test("a charge and a restart are invoiced now, a credit and the same are not", () => {
  expect([isInvoicedNow("charge"), isInvoicedNow("restart"), isInvoicedNow("credit"), isInvoicedNow("same")]).toEqual([
    true,
    true,
    false,
    false,
  ]);
});
