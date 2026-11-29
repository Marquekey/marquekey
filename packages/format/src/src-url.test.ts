import { describe, expect, test } from "bun:test";
import { isSourceUrl } from "./src-url.ts";

describe("src grammar (F 5.3)", () => {
  test("https with a lowercase host, an optional port and a base path is accepted", () => {
    const accepted = [
      "https://licenses.acme.com",
      "https://acme.com/licensing",
      "https://acme.com:8443/a/b_c~d.e-f",
      "https://localhost",
      "https://xn--acm-bla.com:65535",
      "http://localhost:3000",
      "http://127.0.0.1",
      "http://[::1]:8080/base",
    ];
    for (const src of accepted) {
      expect(isSourceUrl(src)).toBe(true);
    }
  });

  test("anything outside the ASCII grammar is rejected without a runtime URL parser", () => {
    const rejected = [
      "",
      "https://",
      "https://Acme.com",
      "https://acme.com/",
      "https://acme.com.",
      "https://acme..com",
      "https://acme.com//a",
      "https://acme.com/a/",
      "http://acme.com",
      "http://localhost.acme.com",
      "http://[::2]",
      "HTTPS://acme.com",
      "ftp://acme.com",
      "https://acme.com?x=1",
      "https://acme.com#x",
      "https://acme.com/a%20b",
      "https://acme.com\\a",
      "https://user@acme.com",
      "https://acme.com:0",
      "https://acme.com:080",
      "https://acme.com:65536",
      "https://acme.com:",
      "https://acmé.com",
      " https://acme.com",
      "https://acme.com\n",
    ];
    for (const src of rejected) {
      expect(isSourceUrl(src)).toBe(false);
    }
  });

  test("up to 2048 bytes is accepted and one more byte is rejected", () => {
    const prefix = "https://acme.com/";
    const atLimit = prefix + "a".repeat(2_048 - prefix.length);
    expect(isSourceUrl(atLimit)).toBe(true);
    expect(isSourceUrl(`${atLimit}a`)).toBe(false);
  });
});
