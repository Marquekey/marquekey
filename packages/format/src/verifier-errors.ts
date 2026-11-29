export const VERIFIER_ERRORS = [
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
] as const;
export type VerifierError = (typeof VERIFIER_ERRORS)[number];

export const VERIFIER_WARNINGS = ["clock_skew", "dev_root_ignored", "revocation_ignored"] as const;
export type VerifierWarning = (typeof VERIFIER_WARNINGS)[number];

export const EXPIRED_REASONS = ["document_expired", "issuer_expired", "issuer_revoked", "clock_rollback"] as const;
export type ExpiredReason = (typeof EXPIRED_REASONS)[number];

const VERIFIER_STATES = ["valid", "grace", "expired"] as const;
type VerifierResult = (typeof VERIFIER_STATES)[number];
export type VerifierState =
  | { result: Exclude<VerifierResult, "expired"> }
  | { result: Extract<VerifierResult, "expired">; reason: ExpiredReason };

export const SDK_VERIFIER_CODES = [
  "invalid_document",
  "unknown_product",
  "mode_mismatch",
  "instance_mismatch",
  "not_yet_valid",
  "invalid_config",
  "revoked_issuer",
  "clock_rollback",
  "license_expired",
] as const;
export type SdkVerifierCode = (typeof SDK_VERIFIER_CODES)[number];

export const VERIFIER_TO_SDK = {
  malformed: "invalid_document",
  too_large: "invalid_document",
  unsupported_version: "invalid_document",
  unsupported_alg: "invalid_document",
  crit_present: "invalid_document",
  typ_mismatch: "invalid_document",
  unknown_root: "invalid_document",
  bad_signature: "invalid_document",
  invalid_src: "invalid_document",
  issuer_capability_missing: "invalid_document",
  issuer_ceiling_exceeded: "invalid_document",
  stale_document: "invalid_document",
  wrong_audience: "unknown_product",
  mode_mismatch: "mode_mismatch",
  instance_mismatch: "instance_mismatch",
  not_yet_valid: "not_yet_valid",
  invalid_config: "invalid_config",
  issuer_revoked: "revoked_issuer",
  clock_rollback: "clock_rollback",
  document_expired: "license_expired",
  issuer_expired: "license_expired",
} as const satisfies Record<VerifierError | ExpiredReason, SdkVerifierCode>;

export const FORMAT_ERROR_CAUSES = ["request_mismatch", "runtime_without_mldsa"] as const;
export type FormatErrorCause = (typeof FORMAT_ERROR_CAUSES)[number];

export class FormatError extends Error {
  readonly code: VerifierError;
  declare readonly cause?: FormatErrorCause;

  constructor(code: VerifierError, cause?: FormatErrorCause) {
    super(code, cause === undefined ? undefined : { cause });
    this.name = "FormatError";
    this.code = code;
  }
}
