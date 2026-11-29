import { describe, expect, test } from "bun:test";
import { decodeBase45, encodeBase45 } from "./base45.ts";
import { utf8 } from "./encoding.ts";
import { codeOf } from "./testing/helpers.ts";

const RFC_9285_EXAMPLES: [string, string][] = [
  ["AB", "BB8"],
  ["Hello!!", "%69 VD92EX0"],
  ["base-45", "UJCLQE7W581"],
  ["ietf!", "QED8WEX0"],
];

describe("base45 of RFC 9285 for the QR alphanumeric mode (F 4.10)", () => {
  test("encodes and decodes the RFC 9285 examples", () => {
    for (const [plain, encoded] of RFC_9285_EXAMPLES) {
      expect(encodeBase45(utf8(plain))).toBe(encoded);
      expect(decodeBase45(encoded)).toEqual(utf8(plain));
    }
  });

  test("every byte value and pair survives a round trip", () => {
    const bytes = new Uint8Array(513).map((_, index) => (index * 7919) & 0xff);
    expect(decodeBase45(encodeBase45(bytes))).toEqual(bytes);
    expect(decodeBase45(encodeBase45(new Uint8Array([0xff, 0xff])))).toEqual(new Uint8Array([0xff, 0xff]));
    expect(encodeBase45(new Uint8Array())).toBe("");
  });

  test("characters outside the alphabet, a dangling character and values beyond a pair or a byte are malformed", async () => {
    for (const text of ["bb8", "BB8=", "B", "BB8B", "GGW", "::"]) {
      expect(await codeOf(() => decodeBase45(text))).toBe("malformed");
    }
  });
});
