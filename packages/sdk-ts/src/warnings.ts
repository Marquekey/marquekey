import { VERIFIER_WARNINGS, type VerifierWarning } from "@marquekey/format/verifier-errors";

export type SdkWarningCode = VerifierWarning | "dev_root_in_use" | "metadata_schema_mismatch" | "clock_skew";

export const SDK_WARNING_CODES: readonly SdkWarningCode[] = [
  ...VERIFIER_WARNINGS,
  "dev_root_in_use",
  "metadata_schema_mismatch",
  "clock_skew",
];

export interface SdkWarning {
  readonly code: SdkWarningCode;
  readonly detail?: string;
}

export type OnWarning = (warning: SdkWarning) => void;
