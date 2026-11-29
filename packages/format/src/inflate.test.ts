import { describe, expect, test } from "bun:test";
import { deflateRawSync } from "node:zlib";
import { inflateRaw } from "./inflate.ts";
import { codeOf } from "./testing/helpers.ts";

const CEILING = 1_238_400;
const STORED_EMPTY_FINAL = [0x01, 0x00, 0x00, 0xff, 0xff];
const FIXED_EMPTY_FINAL = [0x03, 0x00];

function samples(): Uint8Array[] {
  const random = crypto.getRandomValues(new Uint8Array(40_000));
  const text = new TextEncoder().encode("eyJhbGciOiJFZERTQSJ9.eyJhdWQiOiJwcm9kIn0.c2ln".repeat(300));
  return [new Uint8Array(0), random, text, new Uint8Array(70_000).fill(0x41), new Uint8Array([7])];
}

const CODE_LENGTH_LENGTHS: Record<number, number> = { 0: 1, 1: 2, 2: 2 };
const CODE_LENGTH_CODES: Record<number, [number, number]> = { 0: [0b0, 1], 1: [0b10, 2], 2: [0b11, 2] };
const LITERAL_LENGTHS: Record<number, number> = { 97: 2, 256: 2, 257: 1 };

class Bits {
  private readonly bytes: number[] = [];
  private position = 0;

  write(value: number, count: number): Bits {
    for (let index = 0; index < count; index++) {
      this.push(Math.floor(value / 2 ** index) % 2);
    }
    return this;
  }

  code(value: number, count: number): Bits {
    for (let index = count - 1; index >= 0; index--) {
      this.push((value >>> index) & 1);
    }
    return this;
  }

  done(): Uint8Array {
    return new Uint8Array(this.bytes);
  }

  private push(bit: number): void {
    if (this.position % 8 === 0) {
      this.bytes.push(0);
    }
    this.bytes[this.bytes.length - 1] = (this.bytes.at(-1) ?? 0) | (bit << (this.position % 8));
    this.position++;
  }
}

function dynamicHeader(literalCount: number): Bits {
  const stream = new Bits()
    .write(1, 1)
    .write(2, 2)
    .write(literalCount - 257, 5)
    .write(0, 5)
    .write(14, 4);
  for (const symbol of [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1]) {
    stream.write(CODE_LENGTH_LENGTHS[symbol] ?? 0, 3);
  }
  return stream;
}

async function codeOfSync(run: () => unknown): Promise<string | undefined> {
  return codeOf(async () => run());
}

describe("raw DEFLATE decoder of the QR (F 4.10, RFC 1951)", () => {
  test("decodes what zlib compresses at every level and strategy, consuming exactly every byte", () => {
    for (const sample of samples()) {
      for (const options of [
        { level: 0 },
        { level: 1 },
        { level: 9 },
        { level: 9, strategy: 4 },
        { level: 6, strategy: 2 },
      ]) {
        const compressed = new Uint8Array(deflateRawSync(sample, options));
        const inflated = inflateRaw(compressed, CEILING);
        expect(inflated.bytes).toEqual(sample);
        expect(inflated.consumed).toBe(compressed.length);
      }
    }
  });

  test("every truncation of a valid stream is malformed and trailing bytes are not consumed", async () => {
    const compressed = new Uint8Array(deflateRawSync(samples()[2] ?? new Uint8Array(0), { level: 9 }));
    for (let length = 0; length < compressed.length; length++) {
      expect(await codeOfSync(() => inflateRaw(compressed.subarray(0, length), CEILING))).toBe("malformed");
    }
    const trailing = new Uint8Array([...compressed, 0x00, 0x01]);
    expect(inflateRaw(trailing, CEILING).consumed).toBe(compressed.length);
    expect(inflateRaw(new Uint8Array([...FIXED_EMPTY_FINAL, 0x00]), CEILING).consumed).toBe(2);
    expect(inflateRaw(new Uint8Array(STORED_EMPTY_FINAL), CEILING).consumed).toBe(5);
  });

  test("output beyond the ceiling is too_large", async () => {
    const compressed = new Uint8Array(deflateRawSync(new Uint8Array(1_000_000)));
    expect(await codeOfSync(() => inflateRaw(compressed, 999_999))).toBe("too_large");
    expect(inflateRaw(compressed, 1_000_000).bytes).toHaveLength(1_000_000);
  });

  test("a dynamic block with a single one-bit distance code decodes, as in Go compress/flate and zlib", () => {
    const stream = dynamicHeader(258);
    for (let symbol = 0; symbol < 258; symbol++) {
      stream.code(...(CODE_LENGTH_CODES[LITERAL_LENGTHS[symbol] ?? 0] ?? [0, 0]));
    }
    stream.code(...(CODE_LENGTH_CODES[1] ?? [0, 0]));
    stream.code(0b10, 2).code(0b0, 1).code(0b0, 1).code(0b11, 2);
    expect(new TextDecoder().decode(inflateRaw(stream.done(), CEILING).bytes)).toBe("aaaa");
  });

  test("reserved block type, bad stored length, far distance, reserved symbols and bad code sets are malformed", async () => {
    const broken = [
      new Bits().write(1, 1).write(3, 2).done(),
      new Uint8Array([0x01, 0x01, 0x00, 0xff, 0xff]),
      new Uint8Array([0x01, 0x02, 0x00, 0xfd, 0xff, 0x41]),
      new Bits()
        .write(1, 1)
        .write(1, 2)
        .code(0x30 + 0x61, 8)
        .code(0b0000001, 7)
        .code(0b00001, 5)
        .done(),
      new Bits().write(1, 1).write(1, 2).code(0b11000110, 8).done(),
      new Bits().write(1, 1).write(1, 2).code(0b0000001, 7).code(0b11110, 5).done(),
      new Bits().write(1, 1).write(2, 2).write(30, 5).write(0, 5).write(0, 4).write(0, 12).done(),
      new Bits().write(1, 1).write(2, 2).write(0, 5).write(30, 5).write(0, 4).write(0, 12).done(),
      new Bits()
        .write(1, 1)
        .write(2, 2)
        .write(0, 5)
        .write(0, 5)
        .write(15, 4)
        .write(0b001001001001001001001, 21)
        .write(0b001001001001001001001001001001001001, 36)
        .done(),
      new Bits().write(1, 1).write(2, 2).write(0, 5).write(0, 5).write(0, 4).write(2, 3).write(2, 3).write(0, 6).done(),
      new Bits()
        .write(1, 1)
        .write(2, 2)
        .write(0, 5)
        .write(0, 5)
        .write(0, 4)
        .write(1, 3)
        .write(0, 3)
        .write(0, 3)
        .write(1, 3)
        .code(0b1, 1)
        .write(0, 2)
        .done(),
    ];
    for (const bytes of broken) {
      expect(await codeOfSync(() => inflateRaw(bytes, CEILING))).toBe("malformed");
    }
  });
});
