import type { VerifierWarning } from "@marquekey/format/verifier-errors";
import {
  type ArtifactManifestClaims,
  type BundleVerification,
  type DocumentMemory,
  type ExpiredReason,
  evaluateDocumentState,
  FormatError,
  type LicenseClaims,
  type StoredRevocations,
  verifyArtifactManifestBundle,
  verifyBundle,
} from "@marquekey/format/verify";
import { expiredCode, toDocumentError } from "./errors.ts";
import type { LicenseState, SdkErrorCode } from "./types.ts";

export interface VerifierSetup {
  product: string;
  roots: string[];
  mode: "test" | "live";
  devRoot?: string;
  revokedIssuers: string[];
}

export interface StoredDocument {
  memory: DocumentMemory;
  revocations: StoredRevocations;
}

export interface Accepted {
  claims: LicenseClaims;
  issuer: { sub: string; exp: number; grace: number };
  issuerSub: string;
  issuerGraceUntil: number;
  graceUntil: number;
  issuerRevoked: boolean;
  memory: DocumentMemory;
  features: string[];
  limits: Record<string, number>;
}

export interface Verified extends Accepted {
  isExpired: boolean;
  stored: StoredDocument;
  warnings: VerifierWarning[];
}

export interface DocumentState {
  state: Exclude<LicenseState, "unlicensed" | "paused">;
  reason: SdkErrorCode | null;
}

function acceptedOf(result: BundleVerification): Verified {
  const { license, certificate, state } = result;
  return {
    claims: license,
    issuer: { sub: certificate.sub, exp: certificate.exp, grace: certificate.grace },
    issuerSub: certificate.sub,
    issuerGraceUntil: certificate.exp + certificate.grace,
    graceUntil: result.graceUntil,
    issuerRevoked: state.result === "expired" && state.reason === "issuer_revoked",
    memory: result.memory,
    features: result.features,
    limits: result.limits,
    isExpired: state.result === "expired",
    stored: { memory: result.memory, revocations: result.revocations },
    warnings: result.warnings,
  };
}

function assertNotOlderThanStored(verified: Verified, memory: DocumentMemory): void {
  const { sub, iat } = verified.claims;
  const stored = Object.hasOwn(memory.maxIatBySub, sub) ? memory.maxIatBySub[sub] : undefined;
  if (!verified.issuerRevoked && stored !== undefined && iat < stored) {
    throw new FormatError("stale_document");
  }
}

export async function verifyDocument(
  bundle: string,
  setup: VerifierSetup & { instance: string },
  input: StoredDocument & { now: number; installed: boolean; fromFile?: boolean },
): Promise<Verified> {
  try {
    const verified = acceptedOf(
      await verifyBundle(bundle, {
        product: setup.product,
        roots: setup.roots,
        ...(setup.devRoot === undefined ? {} : { devRoot: setup.devRoot }),
        instance: setup.instance,
        revokedIssuers: setup.revokedIssuers,
        now: input.now,
        memory: input.memory,
        revocations: input.revocations,
        installed: input.installed,
        fromFile: input.fromFile ?? false,
      }),
    );
    if (input.installed) {
      assertNotOlderThanStored(verified, input.memory);
    }
    return verified;
  } catch (error) {
    throw toDocumentError(error);
  }
}

export interface VerifiedManifest {
  claims: ArtifactManifestClaims;
  expired: ExpiredReason | null;
  stored: StoredDocument;
  warnings: VerifierWarning[];
}

export async function verifyManifest(
  bundle: string,
  setup: VerifierSetup,
  input: StoredDocument & { now: number },
): Promise<VerifiedManifest> {
  try {
    const result = await verifyArtifactManifestBundle(bundle, {
      product: setup.product,
      roots: setup.roots,
      ...(setup.devRoot === undefined ? {} : { devRoot: setup.devRoot }),
      revokedIssuers: setup.revokedIssuers,
      now: input.now,
      memory: input.memory,
      revocations: input.revocations,
    });
    return {
      claims: result.manifest,
      expired: result.state.result === "expired" ? result.state.reason : null,
      stored: { memory: result.memory, revocations: result.revocations },
      warnings: result.warnings,
    };
  } catch (error) {
    throw toDocumentError(error);
  }
}

const NOT_REVOKED: ReadonlySet<string> = new Set();

export function stateAt(accepted: Accepted, now: number): DocumentState {
  const { state } = evaluateDocumentState({
    document: accepted.claims,
    issuer: accepted.issuer,
    revokedIssuers: accepted.issuerRevoked ? new Set([accepted.issuerSub]) : NOT_REVOKED,
    memory: accepted.memory,
    now,
  });
  if (state.result === "expired") {
    return { state: "expired", reason: expiredCode(state.reason) };
  }
  return { state: state.result, reason: null };
}
