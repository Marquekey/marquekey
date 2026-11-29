import { describe, expect, test } from "bun:test";
import { metadataMatches } from "./metadata.ts";

const schema = {
  type: "object",
  required: ["regions"],
  properties: {
    regions: { type: "array", items: { type: "string", enum: ["us", "eu"] } },
    maxModelSize: { type: "integer", minimum: 1, maximum: 100 },
  },
};

describe("metadata against the catalog schema (02 5.10)", () => {
  test("a document with the same msv and a valid meta matches", () => {
    expect(
      metadataMatches({ msv: 2, meta: { regions: ["us"], maxModelSize: 7 } }, { msv: 2, metadataSchema: schema }),
    ).toBe(true);
  });

  test("another msv does not match", () => {
    expect(metadataMatches({ msv: 3, meta: { regions: ["us"] } }, { msv: 2, metadataSchema: schema })).toBe(false);
  });

  test("a meta that breaks the schema does not match", () => {
    const catalog = { msv: 2, metadataSchema: schema };
    expect(metadataMatches({ msv: 2, meta: { regions: ["asia"] } }, catalog)).toBe(false);
    expect(metadataMatches({ msv: 2, meta: {} }, catalog)).toBe(false);
    expect(metadataMatches({ msv: 2, meta: { regions: [], maxModelSize: 0.5 } }, catalog)).toBe(false);
    expect(metadataMatches({ msv: 2, meta: { regions: [], maxModelSize: 101 } }, catalog)).toBe(false);
  });

  test("without a schema or without msv in the document nothing is checked", () => {
    expect(metadataMatches({ msv: 9, meta: 1 }, undefined)).toBe(true);
    expect(metadataMatches({ msv: 9, meta: 1 }, { msv: 2 })).toBe(true);
    expect(metadataMatches({ meta: 1 }, { msv: 2, metadataSchema: schema })).toBe(true);
  });
});
