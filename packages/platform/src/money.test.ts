import { describe, expect, test } from "bun:test";
import { currencyDigits, formatMoney, parseMoney, toDecimalString } from "./money.ts";

describe("money", () => {
  test("digits per currency", () => {
    expect(currencyDigits("jpy")).toBe(0);
    expect(currencyDigits("usd")).toBe(2);
    expect(currencyDigits("kwd")).toBe(3);
  });

  test("format uses the currency decimals", () => {
    expect(formatMoney(1000, "jpy", "en")).toBe("¥1,000");
    expect(formatMoney(1500, "usd", "en")).toBe("$15.00");
    expect(formatMoney(1500, "kwd", "en")).toMatch(/^KWD\s1\.500$/);
  });

  test("parse respects the currency decimals", () => {
    expect(parseMoney("1000", "jpy")).toBe(1000);
    expect(parseMoney("19,99", "usd")).toBe(1999);
    expect(parseMoney("19.9", "usd")).toBe(1990);
    expect(parseMoney("49", "usd")).toBe(4900);
    expect(parseMoney("1.500", "kwd")).toBe(1500);
  });

  test("parse rejects ambiguous separators", () => {
    expect(parseMoney("1,500", "usd")).toBeNull();
    expect(parseMoney("1.500", "usd")).toBeNull();
    expect(parseMoney("1,500.00", "usd")).toBeNull();
    expect(parseMoney("1.000,50", "usd")).toBeNull();
    expect(parseMoney("1,500", "jpy")).toBeNull();
    expect(parseMoney("-1", "usd")).toBeNull();
    expect(parseMoney("", "usd")).toBeNull();
    expect(parseMoney("1e3", "usd")).toBeNull();
  });

  test("decimal string round trips", () => {
    expect(toDecimalString(1000, "jpy")).toBe("1000");
    expect(toDecimalString(1999, "usd")).toBe("19.99");
    expect(toDecimalString(1500, "usd")).toBe("15");
    expect(toDecimalString(1500, "kwd")).toBe("1.5");
    expect(toDecimalString(5, "usd")).toBe("0.05");
    expect(toDecimalString(null, "usd")).toBe("");
  });
});
