import { describe, expect, test } from "bun:test";
import { CLI_ERRORS, cliErrorEntrySchema, cliExitCodeForStatus } from "./cliErrors.ts";
import { SDK_ERROR_CODES, SDK_ERRORS, sdkErrorEntrySchema } from "./sdkErrors.ts";

describe("SDK error catalog (02 5.19, contratos 5)", () => {
  test("it has exactly the codes of the core list and the own codes of 02", () => {
    expect(([...SDK_ERROR_CODES] as string[]).sort()).toEqual(
      [
        "mode_mismatch",
        "instance_limit_reached",
        "license_expired",
        "feature_not_licensed",
        "unknown_product",
        "clock_skew",
        "clock_rollback",
        "instance_mismatch",
        "trial_instance_mismatch",
        "not_yet_valid",
        "invalid_config",
        "invalid_license_key",
        "invalid_document",
        "revoked_issuer",
        "network_error",
        "server_error",
        "takeover_required",
        "metadata_schema_mismatch",
        "limit_reached",
        "ui_authorize_required",
        "dev_root_in_use",
        "dev_root_ignored",
        "artifact_integrity_failed",
        "artifact_manifest_expired",
        "takeover_rate_limited",
        "not_available",
        "server_status.suspended",
        "server_status.ended",
        "server_status.revoked",
      ].sort(),
    );
  });

  test("every entry is complete, has a docUrl for its own code and no code repeats", () => {
    for (const item of SDK_ERRORS) {
      expect(sdkErrorEntrySchema.safeParse(item).success).toBe(true);
      expect(item.docUrl).toBe(`https://docs.marquekey.com/errors/${item.code}`);
    }
    expect(new Set(SDK_ERROR_CODES).size).toBe(SDK_ERROR_CODES.length);
  });

  test("the development root notices are warnings and the server statuses are statuses", () => {
    const severity = (code: string) => SDK_ERRORS.find((item) => item.code === code)?.severity;
    expect(severity("dev_root_in_use")).toBe("warning");
    expect(severity("dev_root_ignored")).toBe("warning");
    expect(severity("server_status.revoked")).toBe("status");
    expect(severity("clock_skew")).toBe("error");
  });
});

describe("CLI error catalog (02 5.19)", () => {
  test("every entry is complete, has an exit code and no code repeats or comes from the SDK", () => {
    const codes = CLI_ERRORS.map((item) => item.code);
    expect(new Set(codes).size).toBe(codes.length);
    for (const item of CLI_ERRORS) {
      expect(cliErrorEntrySchema.safeParse(item).success).toBe(true);
      expect(SDK_ERROR_CODES as string[]).not.toContain(item.code);
    }
  });

  test("it keeps the inherited exit codes, skips 10 and 11 and uses 12 for differences", () => {
    const exit = (code: string) => CLI_ERRORS.find((item) => item.code === code)?.exitCode;
    expect(exit("credential_missing")).toBe(3);
    expect(exit("missing_permission")).toBe(4);
    expect(exit("unreachable_dns")).toBe(8);
    expect(exit("incompatible_cli")).toBe(9);
    expect(exit("catalog_drift")).toBe(12);
    expect(exit("conformance_failed")).toBe(12);
    expect(exit("interrupted")).toBe(130);
    expect(exit("local_error")).toBe(1);
    expect(exit("canceled")).toBe(1);
    expect(CLI_ERRORS.map((item) => item.exitCode)).not.toContain(10);
    expect(CLI_ERRORS.map((item) => item.exitCode)).not.toContain(11);
  });

  test("the exit code of an API rejection comes from its status", () => {
    expect([401, 403, 404, 409, 400, 422, 429, 500, 503].map(cliExitCodeForStatus)).toEqual([
      3, 4, 5, 6, 7, 7, 7, 1, 1,
    ]);
    expect(CLI_ERRORS.find((item) => item.code === "api_error")?.exitCode).toBe(1);
  });
});
