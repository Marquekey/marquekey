import { describe, expect, test } from "bun:test";
import { SDK_ERROR_CODES } from "@marquekey/contracts/sdkErrors";
import { FORMAT_LIMITS } from "./limits.ts";
import {
  EXPIRED_REASONS,
  FORMAT_ERROR_CAUSES,
  FormatError,
  SDK_VERIFIER_CODES,
  VERIFIER_ERRORS,
  VERIFIER_TO_SDK,
  VERIFIER_WARNINGS,
} from "./verifier-errors.ts";

describe("verifier errors and states (F 4.12)", () => {
  test("the error codes are exactly those of F 4.12", () => {
    expect(([...VERIFIER_ERRORS] as string[]).sort()).toEqual(
      [
        "malformed",
        "too_large",
        "unsupported_version",
        "unsupported_alg",
        "crit_present",
        "typ_mismatch",
        "unknown_root",
        "bad_signature",
        "wrong_audience",
        "mode_mismatch",
        "issuer_capability_missing",
        "issuer_ceiling_exceeded",
        "instance_mismatch",
        "not_yet_valid",
        "invalid_src",
        "stale_document",
        "invalid_config",
      ].sort(),
    );
    expect([...VERIFIER_WARNINGS]).toEqual(["clock_skew", "dev_root_ignored", "revocation_ignored"]);
    expect([...EXPIRED_REASONS]).toEqual(["document_expired", "issuer_expired", "issuer_revoked", "clock_rollback"]);
  });

  test("every error and every expired reason maps to an SDK code as F 4.12 says", () => {
    expect(Object.keys(VERIFIER_TO_SDK).sort()).toEqual([...VERIFIER_ERRORS, ...EXPIRED_REASONS].sort());
    expect(new Set(Object.values(VERIFIER_TO_SDK))).toEqual(new Set(SDK_VERIFIER_CODES));
    expect(VERIFIER_TO_SDK.wrong_audience).toBe("unknown_product");
    expect(VERIFIER_TO_SDK.issuer_revoked).toBe("revoked_issuer");
    expect(VERIFIER_TO_SDK.clock_rollback).toBe("clock_rollback");
    expect(VERIFIER_TO_SDK.document_expired).toBe("license_expired");
    expect(VERIFIER_TO_SDK.stale_document).toBe("invalid_document");
  });

  test("a FormatError carries its code", () => {
    const error = new FormatError("crit_present");
    expect(error.code).toBe("crit_present");
    expect(error).toBeInstanceOf(Error);
    expect(error.cause).toBeUndefined();
    expect(Object.hasOwn(error, "cause")).toBe(false);
  });

  test("a FormatError may carry a cause from F 5.5", () => {
    expect([...FORMAT_ERROR_CAUSES]).toEqual(["request_mismatch"]);
    const error = new FormatError("instance_mismatch", "request_mismatch");
    expect(error.code).toBe("instance_mismatch");
    expect(error.cause).toBe("request_mismatch");
  });
});

describe("fixed shape limits (F 4.11)", () => {
  test("the table of F 4.11", () => {
    expect<Record<string, number>>(FORMAT_LIMITS).toEqual({
      jwsBytes: 64 * 1024,
      bundleBytes: 192 * 1024,
      metaBytes: 4 * 1024,
      metaDepth: 2,
      features: 256,
      limits: 64,
      usage: 32,
      labels: 8,
      manifestFiles: 256,
      keyBytes: 128,
      roots: 8,
      revocationEntries: 500,
      qrCompressedBytes: 1200,
      refreshResponseBytes: 512 * 1024,
      qrDecompressedBytes: 64 * 1024,
      qrInflateCeilingBytes: 1200 * 1032,
    });
  });
});

describe("the SDK error catalog covers the verifier (F 4.12)", () => {
  test("every SDK code the verifier maps to is in the SDK catalog", () => {
    const catalog = new Set<string>(SDK_ERROR_CODES);
    for (const target of new Set(Object.values(VERIFIER_TO_SDK))) {
      expect(catalog.has(target)).toBe(true);
    }
    for (const code of SDK_VERIFIER_CODES) {
      expect(catalog.has(code)).toBe(true);
    }
  });
});
