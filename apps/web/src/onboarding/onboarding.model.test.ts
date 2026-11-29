import assert from "node:assert/strict";
import { test } from "node:test";

test("a plan draft with a limit, price or count that does not parse blocks the step", async () => {
  const { isDraftInvalid } = await import("./onboarding.model.ts");
  const draft = { limits: { seats: "10" }, maxActivations: "", price: "49.00", documentDays: "", graceDays: "" };
  assert.equal(isDraftInvalid(draft, "usd"), false);
  assert.equal(isDraftInvalid({ ...draft, limits: { seats: "1,000" } }, "usd"), true);
  assert.equal(isDraftInvalid({ ...draft, price: "1,200.00" }, "usd"), true);
  assert.equal(isDraftInvalid({ ...draft, graceDays: "2d" }, "usd"), true);
});
