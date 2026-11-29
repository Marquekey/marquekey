import assert from "node:assert/strict";
import { test } from "node:test";
import { render } from "./testing.tsx";

const {
  invalidLimitCodes,
  isAmountInvalid,
  isCountInvalid,
  isDaysInvalid,
  optionalAmount,
  optionalCount,
  parseCount,
  parseLimitValues,
} = await import("./amounts.ts");
const { CountField, DaysField, MoneyField } = await import("./amount-fields.tsx");

test("an amount that parseMoney rejects is invalid, an empty one is not", () => {
  assert.equal(isAmountInvalid("1,000.00", "usd"), true);
  assert.equal(isAmountInvalid("10.5", "jpy"), true);
  assert.equal(isAmountInvalid("$49", "usd"), true);
  assert.equal(isAmountInvalid("", "usd"), false);
  assert.equal(isAmountInvalid("1000.50", "usd"), false);
  assert.equal(optionalAmount("1000.50", "usd"), 100050);
  assert.equal(optionalAmount("  ", "usd"), null);
});

test("counts are whole numbers and an empty one means not set", () => {
  assert.equal(parseCount(" 12 "), 12);
  assert.equal(isCountInvalid("1,000"), true);
  assert.equal(isCountInvalid("1.5"), true);
  assert.equal(isCountInvalid(""), false);
  assert.equal(optionalCount(""), null);
  assert.equal(optionalCount("7"), 7);
  assert.equal(isDaysInvalid("0.5"), false);
  assert.equal(isDaysInvalid("abc"), true);
});

test("limit values keep what parses, skip the ones off by the features, and report the rest", () => {
  const values = { seats: "1,000", users: "", nodes: "10", gated: "x" };
  assert.deepEqual(parseLimitValues(values, new Set(["gated"])), { nodes: 10 });
  assert.deepEqual(invalidLimitCodes(values, new Set(["gated"])), ["seats", "users"]);
  assert.deepEqual(invalidLimitCodes({ nodes: "10" }), []);
});

test("the amount field says what format it wants and marks itself invalid", () => {
  const noop = () => undefined;
  const bad = render(() => <MoneyField id="m" label="Price" currency="usd" value="1,000.00" onChange={noop} />);
  assert.match(bad, /aria-invalid="true"/);
  assert.match(bad, /no thousands separators/);
  const good = render(() => <MoneyField id="m" label="Price" currency="usd" value="1000.00" onChange={noop} />);
  assert.doesNotMatch(good, /aria-invalid="/);
  assert.match(
    render(() => <CountField id="c" label="Seats" value="1,000" onChange={noop} />),
    /aria-invalid="true"/,
  );
  assert.match(
    render(() => <DaysField id="d" label="Days" value="x" onChange={noop} />),
    /aria-invalid="true"/,
  );
});
