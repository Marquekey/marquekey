import { describe, expect, test } from "bun:test";
import { decodeBase64url, encodeBase64url } from "./encoding.ts";
import { codeOf } from "./testing/helpers.ts";

describe("canonical base64url (F 4.1)", () => {
  test("round trips every length and matches RFC 4648 base64url without padding", () => {
    for (let length = 0; length <= 70; length++) {
      const bytes = crypto.getRandomValues(new Uint8Array(length));
      const encoded = encodeBase64url(bytes);
      expect(encoded).toBe(Buffer.from(bytes).toString("base64url"));
      expect(decodeBase64url(encoded)).toEqual(bytes);
    }
  });

  test("padding, characters outside the alphabet and impossible lengths are malformed", async () => {
    for (const text of ["AA==", "AAA=", "A+B/", "AA AA", "AAAAA", "AAé"]) {
      expect(await codeOf(() => decodeBase64url(text))).toBe("malformed");
    }
  });

  test("non-canonical trailing bits are malformed", async () => {
    expect(decodeBase64url("AA")).toEqual(new Uint8Array([0]));
    expect(await codeOf(() => decodeBase64url("AB"))).toBe("malformed");
    expect(decodeBase64url("AAA")).toEqual(new Uint8Array([0, 0]));
    expect(await codeOf(() => decodeBase64url("AAB"))).toBe("malformed");
    const key = encodeBase64url(new Uint8Array(32));
    expect(await codeOf(() => decodeBase64url(`${key.slice(0, 42)}B`))).toBe("malformed");
  });
});
