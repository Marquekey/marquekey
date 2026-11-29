import type { BrandingV1 } from "@marquekey/contracts/public";
import type { SdkErrorCode as CatalogSdkErrorCode } from "@marquekey/contracts/sdkErrors";
import type { ArtifactManifestClaims, BrandClaims } from "@marquekey/format/schemas";
import type { Term } from "@marquekey/format/sign";
import type { VERIFIER_TO_SDK } from "@marquekey/format/verifier-errors";
import type { OnWarning } from "./warnings.ts";

export type LicenseState = "valid" | "grace" | "expired" | "unlicensed" | "paused";
export type ServerStatus = "active" | "suspended" | "ended" | "revoked";
export type RefreshTrigger = "manual" | "limit_reached" | "startup" | "job";
export type OfflineRequestKind = "activation" | "refresh" | "deactivation";

export interface OfflineRequestOptions {
  key?: string;
  takeover?: boolean;
  qr?: boolean;
}

export interface CatalogTypes {
  feature: string;
  limit: string;
  metadata: unknown;
}

export interface CatalogSchema {
  msv?: number;
  metadataSchema?: unknown;
}

export interface LoadOptions {
  product: string;
  catalog?: CatalogSchema;
  publicKey: string | string[];
  devPublicKey?: string;
  server?: string;
  storage?: LicenseStorage;
  upgradeUrl?: string;
  autoRefresh?: boolean;
  clock?: () => number;
  revokedIssuers?: string[];
  onWarning?: OnWarning;
  timeoutMs?: number;
  locale?: string;
  version?: string;
}

export interface StoredLicense {
  readonly version: number;
  readonly data: string;
}

export interface LicenseStorage {
  read(): Promise<StoredLicense | null>;
  write(next: StoredLicense): Promise<void>;
  compareAndSet?(prev: StoredLicense | null, next: StoredLicense): Promise<boolean>;
  subscribe?(cb: (next: StoredLicense | null) => void): () => void;
}

export type Update = ArtifactManifestClaims;

export interface CheckUpdateOptions {
  slug: string;
  channel?: string;
}

export type Branding = BrandingV1;

export type BrandingTextKey = keyof Branding["texts"];

export type LicenseTerm = Term;

export interface LicenseInstance {
  readonly id: string;
  readonly epoch: number;
  readonly activationId: string | null;
}

export interface LicenseCustomer {
  readonly id: string;
  readonly name: string;
}

export interface LicenseDetails {
  readonly licenseId: string;
  readonly plan: string;
  readonly features: readonly string[];
  readonly limits: Readonly<Record<string, number>>;
  readonly issuedAt: string;
  readonly expiresAt: string;
  readonly graceUntil: string;
  readonly contractEndsAt: string | null;
  readonly term: LicenseTerm;
  readonly customer: LicenseCustomer | null;
  readonly mode: "test" | "live" | "dev";
}

export interface License<C extends CatalogTypes = CatalogTypes> {
  readonly state: LicenseState;
  readonly reason: string | null;
  readonly serverStatus: ServerStatus | null;
  readonly serverReason: string | null;
  readonly metadata: C["metadata"];
  readonly instance: LicenseInstance;
  readonly details: LicenseDetails | null;
  readonly branding: Branding | null;
  has(feature: C["feature"]): boolean;
  limit(key: C["limit"]): number;
  require(feature: C["feature"]): void;
  upgradeUrl(feature?: C["feature"]): string | null;
  onChange(cb: (next: License<C>) => void): () => void;
  refresh(opts?: { reason?: RefreshTrigger }): Promise<License<C>>;
  reload(): Promise<License<C>>;
  markRestored(): Promise<void>;
  confirmTakeover(): Promise<License<C>>;
  setServer(url: string | null): Promise<void>;
  activate(key: string, opts?: { takeover?: boolean; force?: boolean }): Promise<License<C>>;
  deactivate(): Promise<void>;
  reportUsage(counters: Partial<Record<C["limit"], number>>): void;
  offlineRequest(kind: OfflineRequestKind, opts?: OfflineRequestOptions): Promise<string>;
  installBundle(text: string): Promise<License<C>>;
  borrow(seconds: number): Promise<License<C>>;
  release(): Promise<void>;
  checkUpdate(opts: CheckUpdateOptions): Promise<Update | null>;
  download(file: string, opts: { to: string }): Promise<void>;
  close(): void;
}

export interface TrialUrlOptions {
  returnUrl: string;
  email?: string;
}

export interface TrialAvailability {
  available: boolean;
  days: number | null;
}

export interface VerifyBrandOptions {
  product: string;
  publicKey: string | string[];
  assets: Record<string, Uint8Array>;
  storage?: LicenseStorage;
  clock?: () => number;
  revokedIssuers?: string[];
  onWarning?: OnWarning;
}

export interface MarquekeySdk {
  load<C extends CatalogTypes = CatalogTypes>(options: LoadOptions): Promise<License<C>>;
  fileStorage(dir: string): LicenseStorage;
  memoryStorage(): LicenseStorage;
  trialAvailable(options: LoadOptions): Promise<TrialAvailability>;
  trialUrl(options: LoadOptions, trial: TrialUrlOptions): Promise<string | null>;
  claimTrial<C extends CatalogTypes = CatalogTypes>(options: LoadOptions): Promise<License<C>>;
  redeemActivationCode<C extends CatalogTypes = CatalogTypes>(options: LoadOptions, code: string): Promise<License<C>>;
  verifyBrand(bundle: string, options: VerifyBrandOptions): Promise<BrandClaims>;
}

export type SdkErrorCode = Exclude<CatalogSdkErrorCode, `server_status.${string}`>;

type VerifierToSdk = typeof VERIFIER_TO_SDK;

export type InvalidDocumentCause = {
  [K in keyof VerifierToSdk]: VerifierToSdk[K] extends "invalid_document" ? K : never;
}[keyof VerifierToSdk];

export interface MarquekeyError extends Error {
  readonly code: SdkErrorCode | (string & {});
  readonly status?: number;
  readonly nextStep: string;
  readonly docUrl: string;
}

export interface InvalidDocumentError extends MarquekeyError {
  readonly code: "invalid_document";
  readonly cause: InvalidDocumentCause;
}

export interface ArtifactNotLicensedError extends MarquekeyError {
  readonly code: "artifact_not_licensed";
  readonly missing: string;
  readonly upgradeUrl: string | null;
}

export interface FeatureNotLicensedError<C extends CatalogTypes = CatalogTypes> extends MarquekeyError {
  readonly code: "feature_not_licensed";
  readonly feature: C["feature"];
  readonly upgradeUrl: string | null;
}
