import { expect, test } from "bun:test";
import { prefixedIdSchema } from "@marquekey/contracts/primitives";
import { encodeUlid, formatId, newId } from "./ids.ts";

const NOW = new Date("2026-10-28T12:00:00.000Z");

test("newId returns a ULID with the prefix that prefixedIdSchema accepts", () => {
  for (let i = 0; i < 200; i++) {
    expect(prefixedIdSchema("ven_").safeParse(newId("ven_", NOW)).success).toBe(true);
  }
  expect(newId("prod_", NOW).startsWith("prod_")).toBe(true);
});

test("the time part comes from now, so ids of a later instant sort after", () => {
  const earlier = newId("lic_", NOW).slice(4, 14);
  const later = newId("lic_", new Date(NOW.getTime() + 1)).slice(4, 14);
  expect(earlier < later).toBe(true);
  expect(encodeUlid(0, new Uint8Array(16))).toBe("0".repeat(26));
  expect(encodeUlid(2 ** 48 - 1, new Uint8Array(16)).slice(0, 10)).toBe("7ZZZZZZZZZ");
});

test("an invalid prefix, a time outside 48 bits or too few random bytes are rejected", () => {
  expect(() => newId("ven" as "ven_", NOW)).toThrow();
  expect(() => newId("Ven_", NOW)).toThrow();
  expect(() => newId("vendor_", NOW)).toThrow();
  expect(() => newId("ven_", new Date(-1))).toThrow();
  expect(() => formatId("ven_", 2 ** 48, new Uint8Array(16))).toThrow();
  expect(() => formatId("ven_", 0, new Uint8Array(15))).toThrow();
});
