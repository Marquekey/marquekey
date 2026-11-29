import { fail } from "./claims.ts";

interface HuffmanTable {
  counts: Uint16Array;
  symbols: Uint16Array;
}

export interface Inflated {
  bytes: Uint8Array;
  consumed: number;
}

const MAX_BITS = 15;
const END_OF_BLOCK = 256;
const MAX_LITERAL_LENGTH_CODES = 286;
const MAX_DISTANCE_CODES = 30;
const LENGTH_BASE = [
  3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258,
];
const LENGTH_EXTRA = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
const DISTANCE_BASE = [
  1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145,
  8193, 12289, 16385, 24577,
];
const DISTANCE_EXTRA = [
  0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13,
];
const REPEATS: readonly (readonly ["previous" | "zero", number, number])[] = [
  ["previous", 3, 2],
  ["zero", 3, 3],
  ["zero", 11, 7],
];
const CODE_LENGTH_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

function huffmanTable(lengths: ArrayLike<number>): HuffmanTable {
  const counts = new Uint16Array(MAX_BITS + 1);
  let maxLength = 0;
  for (let symbol = 0; symbol < lengths.length; symbol++) {
    const length = lengths[symbol] ?? 0;
    counts[length] = (counts[length] ?? 0) + 1;
    maxLength = Math.max(maxLength, length);
  }
  counts[0] = 0;
  const offsets = new Uint16Array(MAX_BITS + 2);
  let code = 0;
  for (let length = 1; length <= MAX_BITS; length++) {
    code = (code << 1) + (counts[length] ?? 0);
    offsets[length + 1] = (offsets[length] ?? 0) + (counts[length] ?? 0);
  }
  const complete = code === 1 << MAX_BITS || maxLength === 0;
  const singleOneBitCode = maxLength === 1 && counts[1] === 1;
  if (code > 1 << MAX_BITS || !(complete || singleOneBitCode)) {
    fail();
  }
  const symbols = new Uint16Array(lengths.length);
  for (let symbol = 0; symbol < lengths.length; symbol++) {
    const length = lengths[symbol] ?? 0;
    if (length !== 0) {
      const slot = offsets[length] ?? 0;
      symbols[slot] = symbol;
      offsets[length] = slot + 1;
    }
  }
  return { counts, symbols };
}

function fixedTables(): { literals: HuffmanTable; distances: HuffmanTable } {
  const lengths = new Uint8Array(288);
  lengths.fill(8, 0, 144);
  lengths.fill(9, 144, 256);
  lengths.fill(7, 256, 280);
  lengths.fill(8, 280, 288);
  return { literals: huffmanTable(lengths), distances: huffmanTable(new Uint8Array(32).fill(5)) };
}

const FIXED = fixedTables();

class Inflater {
  private bitPosition = 0;
  private out: Uint8Array;
  private written = 0;
  private readonly input: Uint8Array;
  private readonly ceiling: number;

  constructor(input: Uint8Array, ceiling: number) {
    this.input = input;
    this.ceiling = ceiling;
    this.out = new Uint8Array(Math.min(ceiling, Math.max(1024, input.length * 4)));
  }

  run(): Inflated {
    let final = 0;
    while (final === 0) {
      final = this.bits(1);
      const type = this.bits(2);
      if (type === 0) {
        this.stored();
      } else if (type === 1) {
        this.codes(FIXED.literals, FIXED.distances);
      } else if (type === 2) {
        const { literals, distances } = this.dynamicTables();
        this.codes(literals, distances);
      } else {
        fail();
      }
    }
    return { bytes: this.out.subarray(0, this.written), consumed: Math.ceil(this.bitPosition / 8) };
  }

  private bits(count: number): number {
    let value = 0;
    for (let index = 0; index < count; index++) {
      const byte = this.input[this.bitPosition >>> 3];
      if (byte === undefined) {
        fail();
      }
      value |= ((byte >>> (this.bitPosition & 7)) & 1) << index;
      this.bitPosition++;
    }
    return value;
  }

  private decode(table: HuffmanTable): number {
    let code = 0;
    let first = 0;
    let index = 0;
    for (let length = 1; length <= MAX_BITS; length++) {
      code |= this.bits(1);
      const count = table.counts[length] ?? 0;
      if (code - first < count) {
        return table.symbols[index + code - first] ?? fail();
      }
      index += count;
      first = (first + count) << 1;
      code <<= 1;
    }
    return fail();
  }

  private ensure(extra: number): void {
    if (this.written + extra > this.ceiling) {
      fail("too_large");
    }
    if (this.written + extra <= this.out.length) {
      return;
    }
    const grown = new Uint8Array(Math.min(this.ceiling, Math.max(this.out.length * 2, this.written + extra)));
    grown.set(this.out.subarray(0, this.written));
    this.out = grown;
  }

  private stored(): void {
    this.bitPosition = Math.ceil(this.bitPosition / 8) * 8;
    const length = this.bits(16);
    const complement = this.bits(16);
    if ((length ^ 0xffff) !== complement) {
      fail();
    }
    const start = this.bitPosition >>> 3;
    if (start + length > this.input.length) {
      fail();
    }
    this.ensure(length);
    this.out.set(this.input.subarray(start, start + length), this.written);
    this.written += length;
    this.bitPosition += length * 8;
  }

  private codes(literals: HuffmanTable, distances: HuffmanTable): void {
    for (let symbol = this.decode(literals); symbol !== END_OF_BLOCK; symbol = this.decode(literals)) {
      if (symbol < END_OF_BLOCK) {
        this.ensure(1);
        this.out[this.written++] = symbol;
        continue;
      }
      const lengthIndex = symbol - END_OF_BLOCK - 1;
      if (lengthIndex >= LENGTH_BASE.length) {
        fail();
      }
      const length = (LENGTH_BASE[lengthIndex] ?? 0) + this.bits(LENGTH_EXTRA[lengthIndex] ?? 0);
      const distanceIndex = this.decode(distances);
      if (distanceIndex >= MAX_DISTANCE_CODES) {
        fail();
      }
      const distance = (DISTANCE_BASE[distanceIndex] ?? 0) + this.bits(DISTANCE_EXTRA[distanceIndex] ?? 0);
      if (distance > this.written) {
        fail();
      }
      this.ensure(length);
      for (let copied = 0; copied < length; copied++) {
        this.out[this.written] = this.out[this.written - distance] ?? 0;
        this.written++;
      }
    }
  }

  private dynamicTables(): { literals: HuffmanTable; distances: HuffmanTable } {
    const literalCount = this.bits(5) + 257;
    const distanceCount = this.bits(5) + 1;
    const codeLengthCount = this.bits(4) + 4;
    if (literalCount > MAX_LITERAL_LENGTH_CODES || distanceCount > MAX_DISTANCE_CODES) {
      fail();
    }
    const codeLengths = new Uint8Array(CODE_LENGTH_ORDER.length);
    for (let index = 0; index < codeLengthCount; index++) {
      codeLengths[CODE_LENGTH_ORDER[index] ?? 0] = this.bits(3);
    }
    const codeLengthTable = huffmanTable(codeLengths);
    const lengths = new Uint8Array(literalCount + distanceCount);
    let index = 0;
    while (index < lengths.length) {
      const symbol = this.decode(codeLengthTable);
      if (symbol < 16) {
        lengths[index++] = symbol;
        continue;
      }
      if (symbol === 16 && index === 0) {
        fail();
      }
      const [value, base, extraBits] = REPEATS[symbol - 16] ?? fail();
      const repeat = base + this.bits(extraBits);
      if (index + repeat > lengths.length) {
        fail();
      }
      lengths.fill(value === "previous" ? (lengths[index - 1] ?? 0) : 0, index, index + repeat);
      index += repeat;
    }
    return {
      literals: huffmanTable(lengths.subarray(0, literalCount)),
      distances: huffmanTable(lengths.subarray(literalCount)),
    };
  }
}

export function inflateRaw(input: Uint8Array, ceiling: number): Inflated {
  return new Inflater(input, ceiling).run();
}
