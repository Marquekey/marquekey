import { describe, expect, test } from "bun:test";
import { constants, deflateRawSync, inflateRawSync } from "node:zlib";
import { FormatError } from "@marquekey/format/sign";
import { decodeRequestQr, FORMAT_LIMITS } from "@marquekey/format/verify";
import fc from "fast-check";

const RUNS = Number(process.env.MARQUEKEY_PROPERTY_RUNS ?? 300);
const SEED =
  process.env.MARQUEKEY_PROPERTY_SEED === undefined ? {} : { seed: Number(process.env.MARQUEKEY_PROPERTY_SEED) };
const SECONDS = Number(process.env.MARQUEKEY_PROPERTY_SECONDS ?? 0);
const BUDGET =
  SECONDS > 0
    ? { numRuns: Number.MAX_SAFE_INTEGER, interruptAfterTimeLimit: SECONDS * 1000, ...SEED }
    : { numRuns: RUNS, ...SEED };
const TIMEOUT_MS = (SECONDS + 120) * 1000;
const PREFIX = "MKQ1:";
const ALPHABET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ $%*+-./:";
const JWS_CHARACTERS = /^[A-Za-z0-9_.-]+$/;
const TOKEN_CHARACTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_.-";

function base45(bytes: Uint8Array): string {
  let out = "";
  for (let start = 0; start < bytes.length; start += 2) {
    const isPair = start + 1 < bytes.length;
    let value = isPair ? (bytes[start] ?? 0) * 256 + (bytes[start + 1] ?? 0) : (bytes[start] ?? 0);
    for (let digit = 0; digit < (isPair ? 3 : 2); digit++) {
      out += ALPHABET.charAt(value % 45);
      value = Math.floor(value / 45);
    }
  }
  return out;
}

type Oracle = { ok: true; token: string } | { ok: false };

function zlibOracle(compressed: Uint8Array): Oracle {
  try {
    const { buffer, engine } = inflateRawSync(compressed, {
      info: true,
      maxOutputLength: FORMAT_LIMITS.qrInflateCeilingBytes,
    }) as unknown as { buffer: Buffer; engine: { bytesWritten: number } };
    if (engine.bytesWritten !== compressed.length || buffer.length > FORMAT_LIMITS.qrDecompressedBytes) {
      return { ok: false };
    }
    const token = buffer.toString("latin1");
    return JWS_CHARACTERS.test(token) ? { ok: true, token } : { ok: false };
  } catch {
    return { ok: false };
  }
}

async function decoded(text: string): Promise<Oracle | { ok: "crash"; error: unknown }> {
  try {
    return { ok: true, token: await decodeRequestQr(text) };
  } catch (error) {
    return error instanceof FormatError ? { ok: false } : { ok: "crash", error };
  }
}

const tokenArbitrary = fc.string({ unit: fc.constantFrom(...TOKEN_CHARACTERS), minLength: 1, maxLength: 3000 });

const deflatedArbitrary = fc
  .record({
    token: tokenArbitrary,
    level: fc.integer({ min: 0, max: 9 }),
    strategy: fc.constantFrom(
      constants.Z_DEFAULT_STRATEGY,
      constants.Z_FILTERED,
      constants.Z_HUFFMAN_ONLY,
      constants.Z_RLE,
      constants.Z_FIXED,
    ),
    memLevel: fc.integer({ min: 1, max: 9 }),
    windowBits: fc.integer({ min: 9, max: 15 }),
  })
  .map(({ token, ...options }) => ({ token, compressed: new Uint8Array(deflateRawSync(token, options)) }))
  .filter(({ compressed }) => compressed.length <= FORMAT_LIMITS.qrCompressedBytes);

const corruptedArbitrary = fc
  .record({
    deflated: deflatedArbitrary,
    flips: fc.array(fc.record({ at: fc.nat(), bit: fc.integer({ min: 0, max: 7 }) }), { minLength: 1, maxLength: 3 }),
    trailing: fc.uint8Array({ maxLength: 2 }),
    cut: fc.nat(),
  })
  .map(({ deflated, flips, trailing, cut }) => {
    const bytes = new Uint8Array(deflated.compressed);
    for (const flip of flips) {
      const at = flip.at % bytes.length;
      bytes[at] = (bytes[at] ?? 0) ^ (1 << flip.bit);
    }
    const kept = cut % 3 === 0 ? bytes.subarray(0, Math.max(1, bytes.length - (cut % 7))) : bytes;
    return new Uint8Array([...kept, ...trailing]);
  });

async function agreesWithZlib(compressed: Uint8Array): Promise<void> {
  const ours = await decoded(PREFIX + base45(compressed));
  expect(ours.ok === "crash" ? ours.error : null).toBeNull();
  expect(ours).toEqual(zlibOracle(compressed));
}

describe("properties of the MKQ1 QR decoder and its own DEFLATE (spec Q 5.7, F 4.11)", () => {
  test(
    "every DEFLATE stream that zlib produces decodes to the same token",
    async () => {
      await fc.assert(
        fc.asyncProperty(deflatedArbitrary, async ({ token, compressed }) => {
          expect(await decodeRequestQr(PREFIX + base45(compressed))).toBe(token);
        }),
        BUDGET,
      );
    },
    TIMEOUT_MS,
  );

  test(
    "a corrupted or trailing DEFLATE stream gets the same verdict as zlib",
    async () => {
      await fc.assert(fc.asyncProperty(corruptedArbitrary, agreesWithZlib), BUDGET);
    },
    TIMEOUT_MS,
  );

  test(
    "random bytes as DEFLATE get the same verdict as zlib",
    async () => {
      await fc.assert(
        fc.asyncProperty(fc.uint8Array({ minLength: 1, maxLength: FORMAT_LIMITS.qrCompressedBytes }), agreesWithZlib),
        BUDGET,
      );
    },
    TIMEOUT_MS,
  );

  test(
    "any text is a QR the decoder rejects with a FormatError or decodes into the JWS alphabet",
    async () => {
      await fc.assert(
        fc.asyncProperty(
          fc.oneof(
            fc.string({ maxLength: 2000 }),
            fc.string({ unit: fc.constantFrom(...ALPHABET), maxLength: 1900 }).map((text) => PREFIX + text),
          ),
          async (text) => {
            const outcome = await decoded(text);
            expect(outcome.ok === "crash" ? outcome.error : null).toBeNull();
            if (outcome.ok === true) {
              expect(JWS_CHARACTERS.test(outcome.token)).toBe(true);
              expect(outcome.token.length).toBeLessThanOrEqual(FORMAT_LIMITS.qrDecompressedBytes);
            }
          },
        ),
        BUDGET,
      );
    },
    TIMEOUT_MS,
  );
});
