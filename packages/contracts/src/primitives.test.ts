import { describe, expect, expectTypeOf, test } from "bun:test";
import type { z } from "zod";
import {
  amountSchema,
  CREDENTIAL_KINDS,
  type CredentialKind,
  credentialKindSchema,
  currencySchema,
  cursorSchema,
  DOCUMENT_MODES,
  type DocumentMode,
  documentModeSchema,
  durationSchema,
  featureKeySchema,
  jktSchema,
  jwkCompositeSchema,
  LIVE_OR_TEST_MODES,
  type LiveOrTest,
  LOCALES,
  labelsSchema,
  limitKeySchema,
  limitValueSchema,
  liveOrTestSchema,
  localeSchema,
  type Mode,
  marquekeyIdSchema,
  modeSchema,
  numericDateSchema,
  pageSchema,
  prefixedIdSchema,
  timestampSchema,
  usageCountersSchema,
} from "./primitives.ts";

const ULID = "01JB7Q2M4X8Z3D5F6G7H9JKMNP";
const JKT = "NzbLsXh8uDCcd-6MNwXF4W_7noWXFZAfHkxZsRGC9Xs";
const MAX_SAFE = Number.MAX_SAFE_INTEGER;

function check(schema: z.ZodType, valid: unknown[], invalid: unknown[]) {
  for (const value of valid) {
    expect({ value, ok: schema.safeParse(value).success }).toEqual({ value, ok: true });
  }
  for (const value of invalid) {
    expect({ value, ok: schema.safeParse(value).success }).toEqual({ value, ok: false });
  }
}

describe("Marquekey ids", () => {
  test("an id is a lowercase prefix of 2 to 5 letters, an underscore and an uppercase ULID", () => {
    check(
      marquekeyIdSchema,
      [`lic_${ULID}`, `wh_${ULID}`, `acme_${ULID}`, `lic_7ZZZZZZZZZZZZZZZZZZZZZZZZZ`],
      [
        `l_${ULID}`,
        `toolong_${ULID}`,
        `LIC_${ULID}`,
        `lic${ULID}`,
        `lic_${ULID.toLowerCase()}`,
        `lic_${ULID.slice(1)}`,
        `lic_${ULID}0`,
        `lic_8${ULID.slice(1)}`,
        `lic_${ULID.slice(0, 25)}I`,
        `lic_${ULID.slice(0, 25)}U`,
        "",
        42,
      ],
    );
  });

  test("an id with another prefix, without its ULID or with the prefix glued on is rejected for that prefix", () => {
    const licenseId = prefixedIdSchema("lic_");
    check(licenseId, [`lic_${ULID}`], [`act_${ULID}`, `lic_${ULID.slice(1)}`, `xlic_${ULID}`, "lic_"]);
    expectTypeOf<z.infer<typeof licenseId>>().toEqualTypeOf<`lic_${string}`>();
  });

  test("asking for a prefix outside the 2 to 5 lowercase letters plus underscore rule throws", () => {
    for (const prefix of ["lic", "l_", "toolong_", "Lic_", "li1_", ""]) {
      expect(() => prefixedIdSchema(prefix)).toThrow();
    }
  });
});

describe("modes, credential kinds and locales", () => {
  test("a mode is test, live or an environment e_ with 1 to 20 lowercase letters, digits or dashes", () => {
    check(
      modeSchema,
      ["test", "live", "e_staging", "e_qa-2", `e_${"a".repeat(20)}`],
      ["dev", "e_", `e_${"a".repeat(21)}`, "e_Staging", "e_qa_2", "E_qa", "TEST", ""],
    );
    expectTypeOf<Mode>().toEqualTypeOf<"test" | "live" | `e_${string}`>();
  });

  test("a key prefix mode is only test or live, and a document mode also allows dev but never an environment", () => {
    expect([...LIVE_OR_TEST_MODES]).toEqual(["test", "live"]);
    expect([...DOCUMENT_MODES]).toEqual(["test", "live", "dev"]);
    check(liveOrTestSchema, ["test", "live"], ["dev", "e_staging"]);
    check(documentModeSchema, ["test", "live", "dev"], ["e_staging", "Live"]);
    expectTypeOf<LiveOrTest>().toEqualTypeOf<"test" | "live">();
    expectTypeOf<DocumentMode>().toEqualTypeOf<"test" | "live" | "dev">();
  });

  test("a credential kind or a locale outside the closed list is rejected", () => {
    expect([...CREDENTIAL_KINDS]).toEqual(["cookie", "cli", "api_key", "instance"]);
    expect([...LOCALES]).toEqual(["en", "es", "pt-BR", "de", "hi", "ar"]);
    check(credentialKindSchema, ["cookie", "cli", "api_key", "instance"], ["session", "web", "apiKey"]);
    check(localeSchema, ["en", "es", "pt-BR", "de", "hi", "ar"], ["pt", "pt-br", "en-US", "fr"]);
    expectTypeOf<CredentialKind>().toEqualTypeOf<"cookie" | "cli" | "api_key" | "instance">();
  });
});

describe("format primitives (F 4.2)", () => {
  test("a feature or limit key follows the dotted grammar of up to 128 bytes and never is a wildcard", () => {
    const valid = ["sso", "export_csv", "reports.advanced", "storage.maxFiles", "a.b.c.d", "seats", "x".repeat(128)];
    const invalid = ["*", "", "Sso", "1seat", "a.b.c.d.e", "a..b", "a.", "x".repeat(129), "año", "a b"];
    check(featureKeySchema, valid, invalid);
    check(limitKeySchema, valid, invalid);
  });

  test("limit values, dates and durations are non negative safe integers", () => {
    for (const schema of [limitValueSchema, numericDateSchema, durationSchema]) {
      check(schema, [0, 1, 1792310400, MAX_SAFE], [-1, 1.5, MAX_SAFE + 1, Number.NaN, Infinity, "1", null]);
    }
  });

  test("a thumbprint is canonical unpadded base64url of 32 bytes", () => {
    check(
      jktSchema,
      [JKT, `${"A".repeat(42)}A`, `${"_".repeat(42)}w`],
      [`${JKT}=`, JKT.slice(1), `${JKT}A`, `${JKT.slice(0, 42)}t`, `${JKT.slice(0, 42)}+`, `${JKT.slice(0, 41)}/s`],
    );
  });

  test("a public composite JWK tolerates unknown members but never carries priv, d or seed", () => {
    const pub = `${"A".repeat(2645)}g`;
    const jwk = { kty: "AKP", alg: "mldsa65-ed25519", pub };
    check(
      jwkCompositeSchema,
      [jwk, { ...jwk, kid: JKT, use: "sig" }],
      [
        { ...jwk, priv: JKT },
        { ...jwk, d: JKT },
        { ...jwk, seed: JKT },
        { ...jwk, kty: "OKP" },
        { ...jwk, alg: "EdDSA" },
        { ...jwk, pub: `${pub}=` },
        { ...jwk, pub: pub.slice(1) },
        { ...jwk, pub: `${"A".repeat(2645)}B` },
        { kty: "OKP", crv: "Ed25519", x: JKT },
        { kty: "AKP", alg: "mldsa65-ed25519" },
      ],
    );
  });

  test("more than 8 labels, or a value longer than 64 bytes or not printable ASCII, is rejected", () => {
    const eight = Object.fromEntries(Array.from({ length: 8 }, (_, i) => [`k${i}`, "v"]));
    check(
      labelsSchema,
      [{}, { profile: "edge", "edition.name": "Pro Plus ~!" }, eight, { k: "x".repeat(64) }, { k: "" }],
      [{ ...eight, k8: "v" }, { k: "x".repeat(65) }, { k: "tab\there" }, { k: "ñ" }, { Bad: "v" }, { k: 1 }, []],
    );
  });

  test("more than 32 usage counters, or a counter that is not a non negative integer, is rejected", () => {
    const thirtyTwo = Object.fromEntries(Array.from({ length: 32 }, (_, i) => [`c${i}`, i]));
    check(
      usageCountersSchema,
      [{}, { seats: 3, "sso.users": 0 }, thirtyTwo, { big: MAX_SAFE }],
      [{ ...thirtyTwo, c32: 1 }, { seats: -1 }, { seats: 1.5 }, { "1seats": 1 }, { seats: "3" }],
    );
  });
});

describe("API primitives", () => {
  test("an API timestamp is an RFC 3339 date-time string, never a number or a bare date", () => {
    check(
      timestampSchema,
      ["2026-10-28T12:00:00Z", "2026-10-28T12:00:00.123Z", "2026-10-28T09:00:00-03:00"],
      ["2026-10-28", "2026-10-28 12:00:00Z", "1792310400", 1792310400, "2026-13-01T00:00:00Z"],
    );
  });

  test("money is a lowercase ISO 4217 currency and a non negative integer amount in minor units", () => {
    check(currencySchema, ["usd", "eur", "brl"], ["USD", "us", "usdd", "u$d"]);
    check(amountSchema, [0, 1999, MAX_SAFE], [-1, 19.99, "1999", MAX_SAFE + 1]);
  });

  test("a page is { data, nextCursor } with an opaque base64url cursor or null at the end", () => {
    check(cursorSchema, ["abc", "eyJpZCI6ImxpY18ifQ", "a-b_c"], ["", "a=b", "a b", "a+b", "x".repeat(513)]);
    const page = pageSchema(marquekeyIdSchema);
    check(
      page,
      [
        { data: [], nextCursor: null },
        { data: [`lic_${ULID}`], nextCursor: "abc" },
      ],
      [{ data: [`lic_${ULID}`] }, { data: ["nope"], nextCursor: null }, { items: [], nextCursor: null }],
    );
    expectTypeOf<z.infer<typeof page>>().toEqualTypeOf<{ data: `${string}_${string}`[]; nextCursor: string | null }>();
  });
});
