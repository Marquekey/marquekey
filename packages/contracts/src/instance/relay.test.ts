import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  batchRequestLineSchema,
  batchResultLineSchema,
  RELAY_EXPORT_CANON_PREFIX,
  RELAY_TRAILER_START,
  relayExportCanon,
  relayTrailerSchema,
} from "./relay.ts";
import vector from "./relay.vector.json" with { type: "json" };

async function isSigned(canon: string, signature: string): Promise<boolean> {
  const key = await crypto.subtle.importKey(
    "raw",
    Buffer.from(vector.publicKey, "base64url"),
    { name: "Ed25519" },
    false,
    ["verify"],
  );
  return crypto.subtle.verify(
    { name: "Ed25519" },
    key,
    Buffer.from(signature, "base64url"),
    new TextEncoder().encode(canon),
  );
}

function split(file: string) {
  const end = file.trimEnd();
  const start = end.lastIndexOf("\n") + 1;
  return { lines: file.slice(0, start), trailer: end.slice(start) };
}

function sha256Hex(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

describe("the shared vector of the relay .mkbatch", () => {
  test("pins the canon prefix and the start of the trailer line", () => {
    expect(RELAY_EXPORT_CANON_PREFIX).toBe(vector.canonPrefix);
    expect(RELAY_TRAILER_START).toBe(vector.trailerStart);
  });

  for (const entry of vector.exports) {
    test(`${entry.name}: the lines, the canon, the signature and the file match`, async () => {
      expect(entry.lines).toBe(entry.requests.map((request) => `${JSON.stringify({ request })}\n`).join(""));
      for (const line of entry.lines.trimEnd().split("\n")) {
        expect(batchRequestLineSchema.parse(JSON.parse(line))).toEqual(JSON.parse(line));
      }
      expect(sha256Hex(entry.lines)).toBe(entry.linesSha256);
      const lastImportAt = entry.lastImportAt === "" ? undefined : entry.lastImportAt;
      expect(
        relayExportCanon({ relay: entry.relay, exportedAt: entry.exportedAt, lastImportAt }, entry.linesSha256),
      ).toBe(entry.canon);
      expect(await isSigned(entry.canon, entry.signature)).toBe(true);
      const { lines, trailer } = split(entry.file);
      expect(lines).toBe(entry.lines);
      expect(trailer.startsWith(RELAY_TRAILER_START)).toBe(true);
      expect(relayTrailerSchema.parse(JSON.parse(trailer))).toEqual({
        relay: entry.relay,
        exportedAt: entry.exportedAt,
        ...(lastImportAt === undefined ? {} : { lastImportAt }),
        signature: entry.signature,
      });
    });
  }

  for (const entry of vector.invalid) {
    test(`${entry.name}: the signature does not verify`, async () => {
      const { lines, trailer } = split(entry.file);
      const parsed = relayTrailerSchema.parse(JSON.parse(trailer));
      expect(await isSigned(relayExportCanon(parsed, sha256Hex(lines)), parsed.signature)).toBe(false);
    });
  }

  test("every line of the answer file is a result line", () => {
    const lines = vector.result.file.trimEnd().split("\n");
    expect(lines.map((line) => batchResultLineSchema.parse(JSON.parse(line)))).toEqual(vector.result.lines);
  });
});

describe("the relay schemas", () => {
  test("a request line takes an optional positive borrowSeconds and nothing else", () => {
    expect(batchRequestLineSchema.safeParse({ request: "x", borrowSeconds: 60 }).success).toBe(true);
    expect(batchRequestLineSchema.safeParse({ request: "x", borrowSeconds: 0 }).success).toBe(false);
    expect(batchRequestLineSchema.safeParse({ request: "" }).success).toBe(false);
    expect(batchRequestLineSchema.safeParse({ request: "x", other: 1 }).success).toBe(false);
  });

  test("a trailer needs an ISO exportedAt and a signature", () => {
    const base = { relay: "rly_1", exportedAt: "2026-11-09T12:00:00.000Z", signature: "c2ln" };
    expect(relayTrailerSchema.safeParse(base).success).toBe(true);
    expect(relayTrailerSchema.safeParse({ ...base, exportedAt: "yesterday" }).success).toBe(false);
    expect(relayTrailerSchema.safeParse({ ...base, signature: "" }).success).toBe(false);
    expect(relayTrailerSchema.safeParse({ ...base, extra: true }).success).toBe(false);
  });

  test("a result line carries a 64 hex request hash", () => {
    expect(batchResultLineSchema.safeParse({ requestHash: "ab".repeat(32), ok: true }).success).toBe(true);
    expect(batchResultLineSchema.safeParse({ requestHash: "AB".repeat(32), ok: true }).success).toBe(false);
    expect(batchResultLineSchema.safeParse({ requestHash: "ab", ok: false, code: "x" }).success).toBe(false);
  });
});
