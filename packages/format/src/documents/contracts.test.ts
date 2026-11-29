import { describe, expect, expectTypeOf, test } from "bun:test";
import type { HeartbeatBody, RefreshBody } from "@marquekey/contracts/instance";
import * as instance from "@marquekey/contracts/instance";
import * as primitives from "@marquekey/contracts/primitives";
import type { z } from "zod";
import { DOCUMENT_MODES } from "../grammar.ts";
import { JWS_ALG } from "../jws.ts";
import { FORMAT_LIMITS } from "../limits.ts";
import { activationRequestSchema, type RefreshRequest } from "./requests.ts";
import {
  type DocumentMode,
  jwkSchema,
  labelsSchema,
  nonceSchema,
  relativePathSchema,
  sha256HexSchema,
  thumbprintSchema,
  usageSchema,
} from "./types.ts";

type BodyFields = "version" | "usage" | "labels";

describe("format and contracts describe the same wire types (01 4.5, F 4.3 and 4.9)", () => {
  test("the document mode is the same list and the same type", () => {
    expect([...DOCUMENT_MODES]).toEqual([...primitives.DOCUMENT_MODES]);
    expectTypeOf<DocumentMode>().toEqualTypeOf<primitives.DocumentMode>();
  });

  test("labels, usage, the JWK and the thumbprint have the same types and accept the same values", () => {
    expectTypeOf<z.infer<typeof labelsSchema>>().toEqualTypeOf<z.infer<typeof primitives.labelsSchema>>();
    expectTypeOf<z.infer<typeof usageSchema>>().toEqualTypeOf<z.infer<typeof primitives.usageCountersSchema>>();
    expectTypeOf<z.infer<typeof jwkSchema>>().toEqualTypeOf<z.infer<typeof primitives.jwkCompositeSchema>>();
    expectTypeOf<z.infer<typeof thumbprintSchema>>().toEqualTypeOf<z.infer<typeof primitives.jktSchema>>();

    const nineLabels = Object.fromEntries(Array.from({ length: 9 }, (_, index) => [`k${index}`, "v"]));
    const labelSamples = [{ profile: "edge" }, { Profile: "x" }, { p: "x".repeat(65) }, { p: "é" }, nineLabels];
    for (const sample of labelSamples) {
      expect(labelsSchema.safeParse(sample).success).toBe(primitives.labelsSchema.safeParse(sample).success);
    }
    const usageSamples = [{ seats: 1 }, { seats: -1 }, { seats: 1.5 }, { "sso.users": Number.MAX_SAFE_INTEGER }];
    for (const sample of usageSamples) {
      expect(usageSchema.safeParse(sample).success).toBe(primitives.usageCountersSchema.safeParse(sample).success);
    }
    const pub = `${"A".repeat(2645)}g`;
    const jwk = { kty: "AKP", alg: "mldsa65-ed25519", pub };
    const jwkSamples = [
      jwk,
      { ...jwk, priv: pub },
      { ...jwk, d: pub },
      { ...jwk, seed: pub },
      { ...jwk, pub: `${pub.slice(0, -1)}B` },
      { ...jwk, alg: "EdDSA" },
      { ...jwk, kty: "OKP" },
      { ...jwk, kid: "k" },
      { kty: "OKP", crv: "Ed25519", x: "NzbLsXh8uDCcd-6MNwXF4W_7noWXFZAfHkxZsRGC9Xs" },
    ];
    for (const sample of jwkSamples) {
      expect(jwkSchema.safeParse(sample).success).toBe(primitives.jwkCompositeSchema.safeParse(sample).success);
    }
    const thumbprints = [
      "NzbLsXh8uDCcd-6MNwXF4W_7noWXFZAfHkxZsRGC9Xs",
      "NzbLsXh8uDCcd-6MNwXF4W_7noWXFZAfHkxZsRGC9Xt",
      pub,
    ];
    for (const sample of thumbprints) {
      expect(thumbprintSchema.safeParse(sample).success).toBe(primitives.jktSchema.safeParse(sample).success);
    }
    expect(primitives.COMPOSITE_ALGORITHM).toBe(JWS_ALG);
  });

  test("the artifact file path of /v1/instance/artifacts accepts and rejects what the format relative path does", () => {
    const samples = [
      "bin/app",
      "a/.config/b..c",
      "../x",
      "a/../b",
      "./a",
      "bin/..",
      "..",
      "/etc/passwd",
      "a//b",
      "a b",
    ];
    for (const sample of samples) {
      expect(instance.relativePathSchema.safeParse(sample).success).toBe(relativePathSchema.safeParse(sample).success);
    }
    expect(samples.map((sample) => relativePathSchema.safeParse(sample).success)).toContain(false);
  });

  test("the size limits that contracts repeats are the ones of FORMAT_LIMITS", () => {
    expect(instance.JWS_MAX_BYTES).toBe(FORMAT_LIMITS.jwsBytes);
    expect(instance.BUNDLE_MAX_BYTES).toBe(FORMAT_LIMITS.bundleBytes);
    expect(primitives.KEY_MAX_BYTES).toBe(FORMAT_LIMITS.keyBytes);
  });

  test("the nonce and the SHA-256 accept and reject the same samples", () => {
    const nonceSamples = [
      "AAAAAAAAAAAAAAAAAAAAAA",
      "AAAAAAAAAAAAAAAAAAAAAQ",
      "AAAAAAAAAAAAAAAAAAAAAB",
      "A".repeat(21),
      "A".repeat(23),
      "AAAAAAAAAAAAAAAAAAAA+A",
      "",
    ];
    for (const sample of nonceSamples) {
      expect(nonceSchema.safeParse(sample).success).toBe(instance.nonceSchema.safeParse(sample).success);
    }
    const shaSamples = [
      "0".repeat(64),
      "a".repeat(64),
      "A".repeat(64),
      "0".repeat(63),
      "0".repeat(65),
      "g".repeat(64),
      "",
    ];
    for (const sample of shaSamples) {
      expect(sha256HexSchema.safeParse(sample).success).toBe(instance.sha256HexSchema.safeParse(sample).success);
    }
    expect(nonceSamples.map((sample) => nonceSchema.safeParse(sample).success)).toContain(true);
    expect(shaSamples.map((sample) => sha256HexSchema.safeParse(sample).success)).toContain(false);
  });

  test("the refresh and heartbeat bodies carry the same fields as a refresh-request+jwt", () => {
    expectTypeOf<Pick<RefreshBody, BodyFields>>().toEqualTypeOf<Pick<RefreshRequest, BodyFields>>();
    expectTypeOf<Required<Pick<HeartbeatBody, BodyFields>>>().toEqualTypeOf<
      Required<Pick<RefreshRequest, BodyFields>>
    >();
  });

  test("the activation request has exactly the fields that 01 4.5 lists", () => {
    expect(Object.keys(activationRequestSchema.shape).sort()).toEqual(
      [
        "aud",
        "mod",
        "jwk",
        "lkh",
        "alc",
        "epoch",
        "nonce",
        "iat",
        "takeover",
        "hostname",
        "version",
        "usage",
        "labels",
      ].sort(),
    );
  });
});
