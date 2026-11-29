import { isDeepStrictEqual } from "node:util";
import { activations } from "@marquekey/db/activations";
import { defineMessage } from "@marquekey/i18n";
import { and, eq } from "drizzle-orm";
import {
  isFloatingPlan,
  type LeaseRow,
  liveLeaseOf,
  noteLeaseDocument,
} from "../enterprise/floating-pool/floating-pool.service.ts";
import { KmsUnavailable, recordKmsFailure } from "../enterprise/kms/kms.signer.ts";
import { type Deps, scopeOf, type Tx } from "../infra/context.ts";
import { AppError } from "../infra/errors.ts";
import { vendorSetting } from "../infra/settings.ts";
import {
  type DocumentChange,
  type DocumentChannel,
  type DocumentStatus,
  documentStatus,
  type IssuedDocument,
  issueLicenseDocument,
  type KnownTerms,
  type LicenseRow,
  licenseForDocument,
  renewAfterFractionOf,
  resignLicenseDocument,
  servesLicense,
} from "../licenses/licenses.documents.ts";
import { isIssuerRevoked } from "../trust/trust.sign.ts";

export type ActivationRow = typeof activations.$inferSelect;

export interface DocumentOptions {
  channel?: DocumentChannel;
  req?: string;
  resignOnly?: boolean;
  version?: string;
  notAfter?: Date;
  lease?: LeaseRow;
  renewAfterFraction?: number;
  isFloating?: boolean;
}

export interface RefreshedDocument {
  changed: boolean;
  reason: DocumentChange | null;
  bundle: string | null;
  renewAfter: Date | null;
  known?: KnownTerms | undefined;
}

function channelOf(activation: ActivationRow, options: DocumentOptions): DocumentChannel {
  return options.channel ?? (activation.isOffline ? "offline" : "online");
}

function versionOf(activation: ActivationRow, options: DocumentOptions): string | null {
  return options.version ?? activation.version;
}

function activationNotFound() {
  return new AppError("activation_not_found", defineMessage("the activation does not exist"));
}

async function storeDocument(tx: Tx, activation: ActivationRow, issued: IssuedDocument) {
  await tx
    .update(activations)
    .set({
      documentJti: issued.jti,
      documentKid: issued.kid,
      documentTermsHash: issued.termsHash,
      bundle: issued.bundle,
      documentExpiresAt: issued.expiresAt,
    })
    .where(and(eq(activations.vendorId, activation.vendorId), eq(activations.id, activation.id)));
}

async function issueWith(
  deps: Deps,
  tx: Tx,
  input: {
    activation: ActivationRow;
    license: LicenseRow;
    options: DocumentOptions;
    renewAfterFraction: number;
    known?: KnownTerms | undefined;
  },
): Promise<IssuedDocument> {
  const { activation, options } = input;
  const issued = await issueLicenseDocument(deps, tx, {
    license: input.license,
    activationId: activation.id,
    instanceJkt: activation.instanceJkt,
    channel: channelOf(activation, options),
    ...(options.req === undefined ? {} : { req: options.req }),
    previousTermsHash: activation.documentTermsHash,
    renewAfterFraction: input.renewAfterFraction,
    version: versionOf(activation, options),
    notAfter: options.notAfter,
    known: input.known,
  });
  await storeDocument(tx, activation, issued);
  if (options.lease) {
    await noteLeaseDocument(tx, options.lease, issued.jti);
  }
  return issued;
}

async function fractionOf(tx: Tx, license: LicenseRow, options: DocumentOptions): Promise<number> {
  if (options.notAfter) {
    return vendorSetting(tx, license.vendorId, "floating.renewFraction");
  }
  return options.renewAfterFraction ?? renewAfterFractionOf(tx, license);
}

function isFloating(tx: Tx, license: LicenseRow, options: DocumentOptions): Promise<boolean> {
  return options.isFloating === undefined ? isFloatingPlan(tx, license) : Promise.resolve(options.isFloating);
}

async function boundByLease(
  deps: Deps,
  tx: Tx,
  input: { activation: ActivationRow; license: LicenseRow; options: DocumentOptions },
): Promise<DocumentOptions | null> {
  const { activation, license, options } = input;
  if (options.resignOnly === true || !(await isFloating(tx, license, options))) {
    return options;
  }
  const lease = await liveLeaseOf(tx, activation, deps.now());
  return lease ? { ...options, notAfter: lease.expiresAt, lease } : null;
}

export async function issueActivationDocument(
  deps: Deps,
  tx: Tx,
  activation: ActivationRow,
  license: LicenseRow,
  options: DocumentOptions = {},
): Promise<IssuedDocument> {
  const renewAfterFraction = await fractionOf(tx, license, options);
  return issueWith(deps, tx, { activation, license, options, renewAfterFraction });
}

function isServed(deps: Deps, activation: ActivationRow, license: LicenseRow, options: DocumentOptions): boolean {
  return activation.status === "active" && options.resignOnly !== true && servesLicense(license, deps.now());
}

async function statusWith(
  deps: Deps,
  tx: Tx,
  input: { activation: ActivationRow; license: LicenseRow; renewAfterFraction: number; options: DocumentOptions },
): Promise<DocumentStatus> {
  const { activation, license, renewAfterFraction, options } = input;
  if (activation.status !== "active" && options.resignOnly !== true) {
    return { change: null, renewAfter: null };
  }
  if (isServed(deps, activation, license, options)) {
    const status = await documentStatus(deps, tx, {
      license,
      current: {
        jti: activation.documentJti,
        kid: activation.documentKid,
        termsHash: activation.documentTermsHash,
        bundle: activation.bundle,
      },
      renewAfterFraction,
      version: versionOf(activation, options),
    });
    if (options.lease && status.change === "renew") {
      return { change: null, renewAfter: null };
    }
    return status.change === null && options.req !== undefined ? { ...status, change: "request" } : status;
  }
  const isResignable =
    license.status !== "revoked" &&
    activation.bundle !== null &&
    activation.documentTermsHash !== null &&
    activation.documentKid !== null &&
    (await isIssuerRevoked(tx, scopeOf(activation), activation.documentKid));
  return { change: isResignable ? "issuer_revoked" : null, renewAfter: null };
}

export async function activationDocumentStatus(
  deps: Deps,
  tx: Tx,
  activation: ActivationRow,
  license: LicenseRow,
  options: DocumentOptions = {},
): Promise<DocumentStatus> {
  const bound = await boundByLease(deps, tx, { activation, license, options });
  if (!bound) {
    return { change: null, renewAfter: null };
  }
  const renewAfterFraction = await fractionOf(tx, license, bound);
  return statusWith(deps, tx, { activation, license, renewAfterFraction, options: bound });
}

function unchanged(
  deps: Deps,
  input: { activation: ActivationRow; license: LicenseRow; options: DocumentOptions; status: DocumentStatus },
): RefreshedDocument {
  const bundle = isServed(deps, input.activation, input.license, input.options) ? input.activation.bundle : null;
  return { changed: false, reason: null, bundle, renewAfter: input.status.renewAfter, known: input.status.known };
}

export async function refreshActivationDocument(
  deps: Deps,
  tx: Tx,
  activation: ActivationRow,
  requested: DocumentOptions = {},
  read?: LicenseRow,
): Promise<RefreshedDocument> {
  const license = read ?? (await licenseForDocument(tx, activation, "none"));
  const options = await boundByLease(deps, tx, { activation, license, options: requested });
  if (!options) {
    return { changed: false, reason: null, bundle: null, renewAfter: null };
  }
  const renewAfterFraction = await fractionOf(tx, license, options);
  const status = await statusWith(deps, tx, { activation, license, renewAfterFraction, options });
  if (status.change === null) {
    return unchanged(deps, { activation, license, options, status });
  }
  const locked = await licenseForDocument(tx, activation, "share");
  const [fresh] = await tx
    .select()
    .from(activations)
    .where(and(eq(activations.vendorId, activation.vendorId), eq(activations.id, activation.id)))
    .for("update");
  if (!fresh) {
    throw activationNotFound();
  }
  const confirmed =
    isDeepStrictEqual(locked, license) && isDeepStrictEqual(fresh, activation)
      ? status
      : await statusWith(deps, tx, { activation: fresh, license: locked, renewAfterFraction, options });
  if (confirmed.change === null) {
    return unchanged(deps, { activation: fresh, license: locked, options, status: confirmed });
  }
  try {
    if (isServed(deps, fresh, locked, options)) {
      const issued = await issueWith(deps, tx, {
        activation: fresh,
        license: locked,
        options,
        renewAfterFraction,
        known: confirmed.known,
      });
      return {
        changed: true,
        reason: confirmed.change,
        bundle: issued.bundle,
        renewAfter: issued.renewAfter,
        known: issued.known,
      };
    }
    const { bundle, documentTermsHash } = fresh;
    if (bundle === null || documentTermsHash === null) {
      throw activationNotFound();
    }
    const resigned = await resignLicenseDocument(deps, tx, {
      license: locked,
      activationId: fresh.id,
      bundle,
      termsHash: documentTermsHash,
      renewAfterFraction,
      version: versionOf(fresh, options),
    });
    await storeDocument(tx, fresh, resigned);
    return { changed: true, reason: confirmed.change, bundle: resigned.bundle, renewAfter: resigned.renewAfter };
  } catch (error) {
    if (!(error instanceof KmsUnavailable)) {
      throw error;
    }
    await recordKmsFailure(deps, tx, error.key, error.failure);
    return unchanged(deps, { activation: fresh, license: locked, options, status: confirmed });
  }
}
