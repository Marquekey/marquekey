import { COMPOSITE_LENGTHS } from "./composite.ts";
import { JsonNumber, type JsonObject } from "./json.ts";
import { FORMAT_LIMITS } from "./limits.ts";

export const DOCUMENT_MODES = ["test", "live", "dev"] as const;
export type DocumentMode = (typeof DOCUMENT_MODES)[number];

export const ID = /^[A-Za-z0-9_.:-]+$/;
export const FEATURE = /^[a-z][a-zA-Z0-9_-]*(\.[a-zA-Z0-9_-]+){0,3}$/;
export const BASE64URL_32_BYTES = /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/;
export const BASE64URL_16_BYTES = /^[A-Za-z0-9_-]{21}[AQgw]$/;
export const BASE64URL_COMPOSITE_PUBLIC_KEY = new RegExp(`^[A-Za-z0-9_-]{${COMPOSITE_LENGTHS.publicKey - 1}}[AQgw]$`);
export const BASE64URL_COMPOSITE_SIGNATURE = new RegExp(`^[A-Za-z0-9_-]{${COMPOSITE_LENGTHS.signature - 1}}[AQgw]$`);
export const DECIMAL = /^(?:0|[1-9][0-9]*)$/;
export const METHOD = /^[A-Z]+$/;

export const CANON_VERSION = "MK-SIG1";
export const INSTANCE_TARGET_ANCHOR = "/v1/instance/";
export const INSTANCE_HEADERS = {
  key: "Marquekey-Instance-Key",
  license: "Marquekey-Instance-License",
  timestamp: "Marquekey-Instance-Timestamp",
  nonce: "Marquekey-Instance-Nonce",
  signature: "Marquekey-Instance-Signature",
  epoch: "Marquekey-Instance-Epoch",
} as const;
export const UNSIGNED_INSTANCE_ROUTES = [
  "activate",
  "activation-links/redeem",
  "trial/claim",
  "trial/requests",
  "challenge",
  "revocations",
] as const;

export const ISSUER_TYP = "issuer+jwt";
export const LICENSE_TYP = "license+jwt";
export const REVOCATION_TYP = "revocation+jwt";
export const BRAND_TYP = "brand+jwt";
export const EMISSION_REPORT_TYP = "emission-report+jwt";
export const ARTIFACT_MANIFEST_TYP = "artifact-manifest+jwt";

export const BUNDLE_PREFIX = "mkb1";
export const BUNDLE_SEPARATOR = "~";
export const BUNDLE_LEAF_TYPS = [LICENSE_TYP, BRAND_TYP, EMISSION_REPORT_TYP, ARTIFACT_MANIFEST_TYP] as const;
export type BundleLeafTyp = (typeof BUNDLE_LEAF_TYPS)[number];

export const ACTIVATION_REQUEST_TYP = "activation-request+jwt";
export const REFRESH_REQUEST_TYP = "refresh-request+jwt";
export const DEACTIVATION_REQUEST_TYP = "deactivation-request+jwt";
export const TRIAL_REQUEST_TYP = "trial-request+jwt";
export const TRIAL_CLAIM_TYP = "trial-claim+jwt";
export const ISSUER_REQUEST_TYP = "issuer-request+jwt";

export const REQUEST_LIFETIMES = {
  networkSeconds: 600,
  fileSeconds: 604_800,
  trialRequestSeconds: 3_600,
  futureToleranceSeconds: 300,
} as const;
export const ISSUER_REQUEST_MAX_LIFETIME_SECONDS = 604_800;
export const NONCE_BYTES = 16;
export const NONCE_WINDOW_SECONDS = 600;

export const PRINTABLE_ASCII = /^[\x20-\x7E]*$/;
export const EMAIL =
  /^(?:[A-Za-z0-9_'+-]+\.)*[A-Za-z0-9_'+-]*[A-Za-z0-9_+-]@(?:[A-Za-z0-9][A-Za-z0-9-]*\.)+[A-Za-z]{2,}$/;
export const SEEN_HASHES_MAX = 10_000;
export const HOSTNAME_MAX_BYTES = 253;
export const VERSION_MAX_BYTES = 64;
export const EMAIL_MAX_BYTES = 254;
export const LABEL_VALUE_MAX_BYTES = 64;

export const SHA256_HEX = /^[0-9a-f]{64}$/;
export const RELATIVE_PATH = /^[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)*$/;
export const ARTIFACT_SLUG = /^[a-z0-9][a-z0-9-]{0,39}$/;
export const RELEASE_ID = /^art_[0-7][0-9A-HJKMNP-TV-Z]{25}$/;
export const INSTALL_PATH_MAX_BYTES = 1024;
const WINDOWS_RESERVED_NAME = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i;

export const REVOKED_KID_MAX_BYTES = 40;
export const ISSUER_ID = /^[a-z]{2,5}_[0-7][0-9A-HJKMNP-TV-Z]{25}$/;

export const ISSUER_CAPABILITIES = ["license.issue", "brand.sign", "report.sign", "artifact.sign"] as const;
export type IssuerCapability = (typeof ISSUER_CAPABILITIES)[number];
export const CAPABILITIES_MAX = 16;
export const ISSUER_NAME_MAX_BYTES = 200;
export const ANY_FEATURE = "*";

export const CUSTOMER_NAME_MAX_BYTES = 200;
export const DEV_DOCUMENT_MAX_LIFETIME_SECONDS = 2_592_000;

const TERM_INTERVAL = /^P[1-9][0-9]{0,3}[DMY]$/;

export type Term =
  | { kind: "subscription"; interval: string }
  | { kind: "perpetual" }
  | { kind: "trial" }
  | { kind: "fixed" };

export function isId(value: unknown): value is string {
  return typeof value === "string" && value.length <= FORMAT_LIMITS.keyBytes && ID.test(value);
}

export function isRelativePath(path: string): boolean {
  return RELATIVE_PATH.test(path) && path.split("/").every((segment) => segment !== "." && segment !== "..");
}

export function isInstallablePath(path: string): boolean {
  return (
    path.length <= INSTALL_PATH_MAX_BYTES &&
    isRelativePath(path) &&
    path.split("/").every((segment) => !segment.endsWith(".") && !WINDOWS_RESERVED_NAME.test(segment))
  );
}

export function isCounter(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

export function isJsonObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value) && !(value instanceof JsonNumber);
}

export function termOf(kind: string, interval: string | undefined): Term {
  if (kind === "perpetual" || kind === "trial") {
    return { kind };
  }
  if (kind === "subscription" && interval !== undefined && TERM_INTERVAL.test(interval)) {
    return { kind, interval };
  }
  return { kind: "fixed" };
}

export function metaDepthOf(value: unknown): number {
  if (Array.isArray(value)) {
    return value.some((entry) => Array.isArray(entry) || isJsonObject(entry)) ? Number.POSITIVE_INFINITY : 0;
  }
  if (!isJsonObject(value)) {
    return 0;
  }
  return 1 + Math.max(0, ...Object.values(value).map(metaDepthOf));
}
