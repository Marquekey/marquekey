import { describe, expect, test } from "bun:test";
import { JsonNumber, type JsonObject, parseJson, rawBytesOf, withPlainNumbers } from "./json.ts";
import { FormatError } from "./verifier-errors.ts";

const MAX_DEPTH = 64;

const encoder = new TextEncoder();

function parse(text: string) {
  return parseJson(encoder.encode(text));
}

function malformed(bytes: Uint8Array): boolean {
  try {
    parseJson(bytes);
    return false;
  } catch (error) {
    return error instanceof FormatError && error.code === "malformed";
  }
}

describe("normative JSON parser (F 4.14)", () => {
  test("parses RFC 8259 values like JSON.parse", () => {
    const text = '{"a": [1, "x", true, false, null, {"b": "\\u00e9\\n\\"\\\\\\/"}], "c": {}}';
    expect(parse(text)).toEqual(JSON.parse(text));
    expect(parse(" \t\r\n[] ")).toEqual([]);
    expect(parse('"\\ud83d\\ude00"')).toBe("\u{1F600}");
  });

  test("duplicate keys are malformed, also when they only match after unescaping", () => {
    expect(malformed(encoder.encode('{"a": 1, "a": 2}'))).toBe(true);
    expect(malformed(encoder.encode('{"a": 1, "\\u0061": 2}'))).toBe(true);
    expect(malformed(encoder.encode('{"o": {"k": 1, "k": 1}}'))).toBe(true);
    expect(parse('{"a": {"a": 1}}')).toEqual({ a: { a: 1 } });
  });

  test("invalid UTF-8, a BOM and lone surrogates are malformed", () => {
    expect(malformed(new Uint8Array([0x22, 0xc3, 0x28, 0x22]))).toBe(true);
    expect(malformed(new Uint8Array([0x22, 0xed, 0xa0, 0x80, 0x22]))).toBe(true);
    expect(malformed(new Uint8Array([0xef, 0xbb, 0xbf, 0x7b, 0x7d]))).toBe(true);
    expect(malformed(encoder.encode('"\\ud800"'))).toBe(true);
    expect(malformed(encoder.encode('"\\udc00"'))).toBe(true);
    expect(malformed(encoder.encode('"\\ud800\\u0041"'))).toBe(true);
  });

  test("only canonical integers below 2^53 become numbers; the rest keep their lexeme", () => {
    expect(parse("[0, 7, 9007199254740991]")).toEqual([0, 7, 9007199254740991]);
    for (const lexeme of ["1.0", "1e3", "-0", "-5", "0.5", "9007199254740992", "9007199254740993"]) {
      const value = parse(lexeme);
      expect(value).toBeInstanceOf(JsonNumber);
      expect((value as JsonNumber).lexeme).toBe(lexeme);
    }
  });

  test("anything outside the RFC 8259 grammar is malformed", () => {
    const invalid = [
      "",
      "{",
      "[1,]",
      '{"a":1,}',
      "01",
      "+1",
      "1.",
      ".5",
      "NaN",
      "'a'",
      '"a\tb"',
      '"\\x41"',
      '"\\u12"',
      "{a: 1}",
      "[1] [2]",
      "tru",
      " {}",
    ];
    for (const text of invalid) {
      expect({ text, malformed: malformed(encoder.encode(text)) }).toEqual({ text, malformed: true });
    }
  });

  test("nesting deeper than the parse cap is malformed instead of overflowing the stack", () => {
    expect(parse(`${"[".repeat(MAX_DEPTH)}${"]".repeat(MAX_DEPTH)}`)).toBeArray();
    expect(malformed(encoder.encode(`${"[".repeat(MAX_DEPTH + 1)}${"]".repeat(MAX_DEPTH + 1)}`))).toBe(true);
    expect(malformed(encoder.encode("[".repeat(100_000)))).toBe(true);
  });

  test("a __proto__ key is an own member and never changes the prototype", () => {
    const value = parse('{"__proto__": {"polluted": true}}') as Record<string, unknown>;
    expect(Object.getPrototypeOf(value)).toBe(Object.prototype);
    expect(Object.keys(value)).toEqual(["__proto__"]);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  test("every object reports the UTF-8 bytes of its raw text, never a re-serialization", () => {
    const raw = '{ "a" : "\\u0061é", "n": 1e3 }';
    const value = parse(`{"meta": ${raw}}`) as { meta: JsonObject };
    expect(rawBytesOf(value.meta)).toBe(encoder.encode(raw).length);
    expect(Object.keys(value.meta)).toEqual(["a", "n"]);
    expect(rawBytesOf({ a: "é" })).toBe(encoder.encode('{"a":"é"}').length);
  });
});

describe("withPlainNumbers (spec 01 5.12, license meta)", () => {
  test("numbers become number when exact and stay as their lexeme when they would lose an integer or overflow", () => {
    const value = parse(
      '{"ratio":1.5,"offset":-2,"exp":2e3,"safe":9007199254740991,"big":9007199254740993,"low":-9007199254740993,"huge":1e400,"list":[0.5,{"x":-0}]}',
    );
    expect(withPlainNumbers(value)).toEqual({
      ratio: 1.5,
      offset: -2,
      exp: 2000,
      safe: 9007199254740991,
      big: "9007199254740993",
      low: "-9007199254740993",
      huge: "1e400",
      list: [0.5, { x: -0 }],
    });
  });

  test("a __proto__ key stays an own key", () => {
    const plain = withPlainNumbers(parse('{"__proto__":{"polluted":1.5}}')) as Record<string, unknown>;
    expect(Object.hasOwn(plain, "__proto__")).toBe(true);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });
});
