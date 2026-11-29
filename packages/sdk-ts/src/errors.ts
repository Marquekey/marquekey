import type { SDK_ERRORS } from "@marquekey/contracts/sdkErrors";
import { type ExpiredReason, FormatError, VERIFIER_TO_SDK } from "@marquekey/format/verifier-errors";
import { RUNTIME_WITHOUT_MLDSA_NEXT_STEP } from "@marquekey/format/verify";
import { contracts, memoized } from "./contracts.ts";
import { fillPlaceholders } from "./messages/text.ts";
import type {
  ArtifactNotLicensedError as ArtifactNotLicensedErrorShape,
  CatalogTypes,
  FeatureNotLicensedError as FeatureNotLicensedErrorShape,
  InvalidDocumentCause,
  InvalidDocumentError as InvalidDocumentErrorShape,
  MarquekeyError as MarquekeyErrorShape,
  SdkErrorCode,
} from "./types.ts";

type MessageValues = Readonly<Record<string, string | number>>;

export interface ErrorDetails {
  message: string;
  nextStep: string;
  docUrl: string;
  status?: number;
}

const catalog = memoized(
  (): ReadonlyMap<string, (typeof SDK_ERRORS)[number]> =>
    new Map(contracts().SDK_ERRORS.map((entry) => [entry.code, entry])),
);

function catalogDetails(code: SdkErrorCode, values: MessageValues = {}, status?: number): ErrorDetails {
  const entry = catalog().get(code);
  if (entry === undefined) {
    throw new Error(`${code} is not in the SDK error catalog`);
  }
  return {
    message: fillPlaceholders(entry.message, values),
    nextStep: fillPlaceholders(entry.nextStep, values),
    docUrl: entry.docUrl,
    ...(status === undefined ? {} : { status }),
  };
}

export class MarquekeyError extends Error implements MarquekeyErrorShape {
  readonly code: SdkErrorCode | (string & {});
  readonly status?: number;
  readonly nextStep: string;
  readonly docUrl: string;

  constructor(code: SdkErrorCode | (string & {}), details: ErrorDetails, options?: ErrorOptions) {
    super(details.message, options);
    this.name = "MarquekeyError";
    this.code = code;
    this.nextStep = details.nextStep;
    this.docUrl = details.docUrl;
    if (details.status !== undefined) {
      this.status = details.status;
    }
  }
}

export class InvalidDocumentError extends MarquekeyError implements InvalidDocumentErrorShape {
  declare readonly code: "invalid_document";
  declare readonly cause: InvalidDocumentCause;

  constructor(cause: InvalidDocumentCause) {
    super("invalid_document", catalogDetails("invalid_document", { cause }), { cause });
    this.name = "InvalidDocumentError";
  }
}

export class FeatureNotLicensedError<C extends CatalogTypes = CatalogTypes>
  extends MarquekeyError
  implements FeatureNotLicensedErrorShape<C>
{
  declare readonly code: "feature_not_licensed";
  readonly feature: C["feature"];
  readonly upgradeUrl: string | null;

  constructor(feature: C["feature"], upgradeUrl: string | null) {
    super("feature_not_licensed", catalogDetails("feature_not_licensed", { feature }));
    this.name = "FeatureNotLicensedError";
    this.feature = feature;
    this.upgradeUrl = upgradeUrl;
  }
}

export class ArtifactNotLicensedError extends MarquekeyError implements ArtifactNotLicensedErrorShape {
  declare readonly code: "artifact_not_licensed";
  readonly missing: string;
  readonly upgradeUrl: string | null;

  constructor(details: ErrorDetails, missing: string, upgradeUrl: string | null) {
    super("artifact_not_licensed", details);
    this.name = "ArtifactNotLicensedError";
    this.missing = missing;
    this.upgradeUrl = upgradeUrl;
  }
}

export function sdkError(code: SdkErrorCode, values: MessageValues = {}, status?: number): MarquekeyError {
  return new MarquekeyError(code, catalogDetails(code, values, status));
}

export function invalidConfig(field: string, cause?: unknown): MarquekeyError {
  return new MarquekeyError(
    "invalid_config",
    catalogDetails("invalid_config", { field }),
    cause === undefined ? undefined : { cause },
  );
}

export const RUNTIME_FIELD = "runtime";

export function runtimeWithoutMldsa(): MarquekeyError {
  return new MarquekeyError(
    "invalid_config",
    { ...catalogDetails("invalid_config", { field: RUNTIME_FIELD }), nextStep: RUNTIME_WITHOUT_MLDSA_NEXT_STEP },
    { cause: "runtime_without_mldsa" },
  );
}

export function expiredCode(reason: ExpiredReason): SdkErrorCode {
  return VERIFIER_TO_SDK[reason];
}

const VERIFIER_CONFIG_FIELDS = "product, publicKey, devPublicKey or revokedIssuers";

export function toDocumentError(error: unknown): MarquekeyError {
  if (!(error instanceof FormatError)) {
    throw error;
  }
  if (error.cause === "runtime_without_mldsa") {
    return runtimeWithoutMldsa();
  }
  const code = VERIFIER_TO_SDK[error.code];
  if (code === "invalid_document") {
    return new InvalidDocumentError(error.code as InvalidDocumentCause);
  }
  const details = catalogDetails(code, { field: VERIFIER_CONFIG_FIELDS });
  return new MarquekeyError(code, details, error.cause === undefined ? undefined : { cause: error.cause });
}
