import { isDeepStrictEqual } from "node:util";
import { licenseDocuments, licenseOverrides, licenses } from "@marquekey/db/licenses";
import { ANY_FEATURE, CUSTOMER_NAME_MAX_BYTES, LICENSE_TYP, licenseClaimsSchema } from "@marquekey/format/schemas";
import {
  FormatError,
  OFFLINE_NBF_BACKDATE_SECONDS,
  ONLINE_NBF_BACKDATE_SECONDS,
  parseBundle,
  parseCompactJws,
} from "@marquekey/format/sign";
import { defineMessage } from "@marquekey/i18n";
import { newId } from "@marquekey/platform/ids";
import { testOrLive } from "@marquekey/platform/modes";
import { fromNumericDate, numericDate } from "@marquekey/platform/time";
import { and, eq } from "drizzle-orm";
import { recordEvent } from "../audit/audit.service.ts";
import { sellableFeatureKeys } from "../catalog/catalog.features.ts";
import { customerName } from "../customers/customers.service.ts";
import { offlineLifeSeconds } from "../enterprise/airgap-documents/airgap-documents.service.ts";
import { type Deps, type RowLock, scopeOf, type Tx } from "../infra/context.ts";
import { sha256Hex } from "../infra/encoding.ts";
import { AppError } from "../infra/errors.ts";
import { canonicalJson } from "../infra/json.ts";
import { vendorSetting } from "../infra/settings.ts";
import {
  addonLimitsOf,
  licenseCommercialOf,
  withAddonLimits,
} from "../license-commercial/license-commercial.service.ts";
import { emitNotice, modeOf } from "../notifications/notifications.service.ts";
import { planWithEntitlements } from "../plans/plans.service.ts";
import { productSrc } from "../product-hosts/product-hosts.service.ts";
import { productForDocument } from "../products/products.service.ts";
import { renewAhead } from "../trust/trust.renewal.ts";
import type { CertificateCeiling } from "../trust/trust.service.ts";
import {
  type ActiveSigner,
  activeSigner,
  isIssuerRevoked,
  isSignedBy,
  type LicenseLeaf,
  signerTermsForVersion,
  signLicenseBundle,
} from "../trust/trust.sign.ts";
import { licenseEventBase } from "./licenses.view.ts";

export type LicenseRow = typeof licenses.$inferSelect;
export type DocumentChannel = "online" | "offline";
export type DocumentChange = "missing" | "issuer_revoked" | "kid" | "src" | "terms" | "renew" | "request";

const SYSTEM = { type: "system" } as const;

type TermsClaims = Pick<
  LicenseLeaf,
  "plan" | "cus" | "cus_name" | "features" | "limits" | "term" | "cte" | "grace" | "meta" | "msv"
>;

export interface ClampedLimit {
  limit: string;
  requested: number | null;
  signed: number;
}

export interface DocumentTerms {
  claims: TermsClaims;
  src: string;
  srcHost: string | null;
  life: Record<DocumentChannel, number>;
  termsHash: string;
  clamped: ClampedLimit[];
}

interface LifeRequest {
  channel: DocumentChannel;
  notAfter?: Date | undefined;
}

export interface DocumentWindow {
  iat: number;
  nbf: number;
  exp: number;
  renewAfter: number;
}

export interface KnownTerms {
  license: LicenseRow;
  kid: string;
  ceiling: CertificateCeiling;
  terms: DocumentTerms;
}

export interface IssuedDocument {
  jti: string;
  kid: string;
  bundle: string;
  termsHash: string;
  expiresAt: Date;
  renewAfter: Date;
  known?: KnownTerms;
}

export interface CurrentDocument {
  jti: string | null;
  kid: string | null;
  termsHash: string | null;
  bundle: string | null;
}

export interface DocumentStatus {
  change: DocumentChange | null;
  renewAfter: Date | null;
  known?: KnownTerms;
}

export function knownTermsFor(
  known: KnownTerms | undefined,
  license: LicenseRow,
  signer: { kid?: string; ceiling: CertificateCeiling },
): DocumentTerms | null {
  if (!known || (signer.kid !== undefined && signer.kid !== known.kid)) {
    return null;
  }
  return isDeepStrictEqual(known.ceiling, signer.ceiling) && isDeepStrictEqual(known.license, license)
    ? known.terms
    : null;
}

export function servesLicense(license: LicenseRow, now: Date): boolean {
  return license.status === "active" && (license.contractEndsAt === null || license.contractEndsAt > now);
}

export function assertLicenseServes(license: LicenseRow, now: Date) {
  if (license.status === "revoked") {
    throw new AppError("license_revoked", defineMessage("the license is revoked"));
  }
  if (license.status === "suspended") {
    throw new AppError("license_suspended", defineMessage("the license is suspended"));
  }
  if (!servesLicense(license, now)) {
    throw new AppError("license_ended", defineMessage("the contract of the license ended"));
  }
}

export async function renewAfterFractionOf(tx: Tx, license: LicenseRow): Promise<number> {
  return vendorSetting(tx, license.vendorId, "documents.renewAfterFraction");
}

export function termsMissing() {
  return new AppError("not_found", defineMessage("the license, its plan or its product were not found"));
}

function sortedByKey(record: Record<string, number>): Record<string, number> {
  return Object.fromEntries(Object.entries(record).sort(([a], [b]) => (a < b ? -1 : 1)));
}

function truncateToBytes(text: string, maxBytes: number): string {
  const encoder = new TextEncoder();
  let kept = "";
  let size = 0;
  for (const character of text) {
    size += encoder.encode(character).length;
    if (size > maxBytes) {
      break;
    }
    kept += character;
  }
  return kept;
}

function srcHostOf(deps: Pick<Deps, "config">, src: string): string | null {
  return src === deps.config.MARQUEKEY_PUBLIC_URL ? null : new URL(src).hostname;
}

function termsHashOf(revision: number, claims: TermsClaims): Promise<string> {
  return sha256Hex(canonicalJson({ revision, ...claims }));
}

function signedClaimsOf(bundle: string) {
  const { leaf } = parseBundle(bundle, LICENSE_TYP);
  return licenseClaimsSchema.parse(parseCompactJws(leaf, LICENSE_TYP).payload);
}

export function signedLimits(input: {
  plan: Record<string, number>;
  overrides: Record<string, number>;
  addons: Record<string, number>;
  ceiling: Record<string, number>;
}): { limits: Record<string, number>; clamped: ClampedLimit[] } {
  const limits = withAddonLimits({ ...input.plan, ...input.overrides }, input.addons);
  const clamped: ClampedLimit[] = [];
  for (const [key, max] of Object.entries(input.ceiling)) {
    const requested = limits[key] ?? null;
    if (requested !== null && requested <= max) {
      continue;
    }
    clamped.push({ limit: key, requested, signed: max });
    limits[key] = max;
  }
  return { limits: sortedByKey(limits), clamped };
}

function featuresWithin(features: readonly string[], ceiling: CertificateCeiling): string[] {
  const allowsAny = ceiling.features.includes(ANY_FEATURE);
  return features.filter((key) => allowsAny || ceiling.features.includes(key)).sort();
}

function renewAfterSeconds(iat: number, exp: number, fraction: number): number {
  return iat + Math.floor((exp - iat) * fraction);
}

export function documentWindow(input: {
  now: Date;
  lifeSeconds: number;
  mdl: number;
  certificateExp: Date;
  cte: number | undefined;
  channel: DocumentChannel;
  renewAfterFraction: number;
}): DocumentWindow {
  const iat = numericDate(input.now);
  const life = Math.min(input.lifeSeconds, input.mdl);
  const exp = Math.min(iat + life, input.cte ?? Number.POSITIVE_INFINITY, numericDate(input.certificateExp));
  const nbf = iat - (input.channel === "offline" ? OFFLINE_NBF_BACKDATE_SECONDS : ONLINE_NBF_BACKDATE_SECONDS);
  return { iat, nbf, exp, renewAfter: renewAfterSeconds(iat, exp, input.renewAfterFraction) };
}

export async function licenseForDocument(
  tx: Tx,
  ref: { vendorId: string; productId: string; mode: string; licenseId: string },
  lock: RowLock,
): Promise<LicenseRow> {
  const query = tx
    .select()
    .from(licenses)
    .where(
      and(
        eq(licenses.vendorId, ref.vendorId),
        eq(licenses.productId, ref.productId),
        eq(licenses.mode, ref.mode),
        eq(licenses.id, ref.licenseId),
      ),
    );
  const [row] = lock === "none" ? await query : await query.for(lock);
  if (!row) {
    throw termsMissing();
  }
  return row;
}

export async function documentTerms(
  deps: Deps,
  tx: Tx,
  license: LicenseRow,
  ceiling: CertificateCeiling,
): Promise<DocumentTerms> {
  const scope = scopeOf(license);
  const product = await productForDocument(tx, scope.vendorId, scope.productId);
  const terms = await planWithEntitlements(tx, scope, license.planId);
  if (!product || !terms) {
    throw termsMissing();
  }
  const { plan, entitlements } = terms;
  const [override] = await tx
    .select()
    .from(licenseOverrides)
    .where(
      and(
        eq(licenseOverrides.vendorId, scope.vendorId),
        eq(licenseOverrides.productId, scope.productId),
        eq(licenseOverrides.mode, scope.mode),
        eq(licenseOverrides.licenseId, license.id),
      ),
    );
  const catalog = entitlements.some((row) => row.kind === "wildcard")
    ? await sellableFeatureKeys(tx, scope.vendorId, scope.productId)
    : [];
  const removed = new Set(override?.featuresRemove ?? []);
  const wanted = new Set([
    ...entitlements.filter((row) => row.kind === "feature").map((row) => row.key),
    ...catalog,
    ...(override?.featuresAdd ?? []),
  ]);
  const { limits, clamped } = signedLimits({
    plan: Object.fromEntries(
      entitlements.filter((row) => row.kind === "limit").map((row) => [row.key, Number(row.value)]),
    ),
    overrides: override?.limits ?? {},
    addons: addonLimitsOf(await licenseCommercialOf(tx, license)),
    ceiling: ceiling.limits,
  });
  const name = product.customerNameInDocument
    ? await customerName(tx, { vendorId: scope.vendorId, mode: scope.mode, customerId: license.customerId })
    : null;
  const meta = { ...(plan.metadata ?? {}), ...(license.metadata ?? {}) };
  const hasMeta = Object.keys(meta).length > 0;
  const claims: TermsClaims = {
    plan: plan.id,
    cus: license.customerId,
    ...(name === null ? {} : { cus_name: truncateToBytes(name, CUSTOMER_NAME_MAX_BYTES) }),
    features: featuresWithin(
      [...wanted].filter((key) => !removed.has(key)),
      ceiling,
    ),
    limits,
    ...(license.term === "perpetual" || license.term === "trial" ? { term: { kind: license.term } } : {}),
    ...(license.contractEndsAt ? { cte: numericDate(license.contractEndsAt) } : {}),
    grace: plan.licensingModel === "floating" ? 0 : (override?.graceSeconds ?? plan.graceSeconds),
    ...(hasMeta ? { meta: meta as NonNullable<LicenseLeaf["meta"]> } : {}),
    ...(hasMeta && plan.msv !== null ? { msv: plan.msv } : {}),
  };
  const src = await productSrc({ ...deps, db: tx }, product, testOrLive(scope.mode), license.resellerId);
  const online = override?.documentSeconds ?? plan.documentSeconds;
  return {
    claims,
    src,
    srcHost: srcHostOf(deps, src),
    life: { online, offline: plan.offlineDocumentSeconds ?? online },
    termsHash: await termsHashOf(license.revision, claims),
    clamped,
  };
}

async function recordIssued(
  tx: Tx,
  license: LicenseRow,
  at: Date,
  data: { jti: string; kid: string; activationId: string | null; resigned: boolean; clamped: ClampedLimit[] },
) {
  const { clamped, ...issued } = data;
  const event = licenseEventBase(license, at);
  await recordEvent(tx, SYSTEM, {
    action: "license.document_issued",
    ...event,
    data: { licenseId: license.id, ...issued },
  });
  if (clamped.length === 0) {
    return;
  }
  await recordEvent(tx, SYSTEM, {
    action: "license.limit_clamped",
    ...event,
    data: { licenseId: license.id, activationId: issued.activationId, kid: issued.kid, clamped },
  });
  const name = await customerName(tx, {
    vendorId: license.vendorId,
    mode: license.mode,
    customerId: license.customerId,
  });
  await emitNotice(tx, {
    type: "license.limit_clamped",
    vendorId: license.vendorId,
    resellerId: license.resellerId,
    mode: modeOf(license.mode),
    subject: { type: "license", ref: license.id, name: name ?? license.id },
    data: { licenseId: license.id, limits: clamped },
    dedupeKey: `license.limit_clamped:${license.id}:${at.toISOString().slice(0, 10)}`,
    at,
  });
}

async function reportRejected(deps: Deps, license: LicenseRow, cause: string, at: Date) {
  await deps.db.transaction(async (tx: Tx) => {
    const name = await customerName(tx, {
      vendorId: license.vendorId,
      mode: license.mode,
      customerId: license.customerId,
    });
    const noticed = await emitNotice(tx, {
      type: "license.document_rejected",
      vendorId: license.vendorId,
      resellerId: license.resellerId,
      mode: modeOf(license.mode),
      subject: { type: "license", ref: license.id, name: name ?? license.id },
      data: { licenseId: license.id, cause },
      dedupeKey: `license.document_rejected:${license.id}:${at.toISOString().slice(0, 10)}`,
      at,
    });
    if (noticed !== null) {
      await recordEvent(tx, SYSTEM, {
        action: "license.document_rejected",
        ...licenseEventBase(license, at),
        data: { licenseId: license.id, cause },
      });
    }
  });
}

async function signOrReport(license: LicenseRow, at: Date, sign: () => Promise<string>) {
  try {
    return await sign();
  } catch (error) {
    if (!(error instanceof FormatError)) {
      throw error;
    }
    const cause = error.code;
    throw new AppError(
      "issuer_unavailable",
      defineMessage("the terms of this license do not fit a signed document; the vendor was notified"),
    ).withAfterRollback((deps) => reportRejected(deps, license, cause, at));
  }
}

function lifeOf(deps: Deps, tx: Tx, license: LicenseRow, terms: DocumentTerms, input: LifeRequest) {
  if (input.notAfter) {
    return numericDate(input.notAfter) - numericDate(deps.now());
  }
  return input.channel === "offline"
    ? offlineLifeSeconds({ ...deps, db: tx }, license.vendorId, terms.life.offline)
    : terms.life.online;
}

async function signerForLife(
  deps: Deps,
  tx: Tx,
  license: LicenseRow,
  input: { signer: ActiveSigner; terms: DocumentTerms; lifeSeconds: number; version: string | null | undefined },
) {
  const { signer, terms, lifeSeconds } = input;
  const iat = numericDate(deps.now());
  const wanted = Math.min(
    iat + Math.min(lifeSeconds, signer.ceiling.mdl),
    terms.claims.cte ?? Number.POSITIVE_INFINITY,
  );
  if (wanted <= numericDate(signer.exp) || !(await renewAhead(deps, tx, signer, wanted))) {
    return { signer, terms };
  }
  const renewed = await activeSigner(deps, tx, signer.scope, license.resellerId, input.version);
  return { signer: renewed, terms: await documentTerms(deps, tx, license, renewed.ceiling) };
}

export async function issueLicenseDocument(
  deps: Deps,
  tx: Tx,
  input: {
    license: LicenseRow;
    activationId: string | null;
    instanceJkt: string;
    channel: DocumentChannel;
    req?: string;
    previousTermsHash: string | null;
    renewAfterFraction: number;
    version?: string | null;
    notAfter?: Date | undefined;
    known?: KnownTerms | undefined;
  },
): Promise<IssuedDocument> {
  const { license } = input;
  const scope = scopeOf(license);
  const current = await activeSigner(deps, tx, scope, license.resellerId, input.version);
  const currentTerms =
    knownTermsFor(input.known, license, current) ?? (await documentTerms(deps, tx, license, current.ceiling));
  const lifeSeconds = await lifeOf(deps, tx, license, currentTerms, input);
  const { signer, terms } =
    input.channel === "offline"
      ? await signerForLife(deps, tx, license, {
          signer: current,
          terms: currentTerms,
          lifeSeconds,
          version: input.version,
        })
      : { signer: current, terms: currentTerms };
  const now = deps.now();
  const window = documentWindow({
    now,
    lifeSeconds,
    mdl: signer.ceiling.mdl,
    certificateExp: signer.exp,
    cte: terms.claims.cte,
    channel: input.channel,
    renewAfterFraction: input.renewAfterFraction,
  });
  if (window.exp <= window.iat) {
    throw new AppError("license_ended", defineMessage("the contract of the license already ended"));
  }
  const jti = newId("doc_", now);
  const bundle = await signOrReport(license, now, () =>
    signLicenseBundle(tx, signer, {
      sub: license.id,
      jti,
      cnf: { jkt: input.instanceJkt },
      iat: window.iat,
      nbf: window.nbf,
      exp: window.exp,
      ...terms.claims,
      src: terms.src,
      ...(input.req === undefined ? {} : { req: input.req }),
    }),
  );
  await tx.insert(licenseDocuments).values({
    jti,
    ...scope,
    licenseId: license.id,
    activationId: input.activationId,
    kid: signer.kid,
    termsHash: terms.termsHash,
    req: input.req ?? null,
    srcHost: terms.srcHost,
    iat: fromNumericDate(window.iat),
    exp: fromNumericDate(window.exp),
  });
  await recordIssued(tx, license, now, {
    jti,
    kid: signer.kid,
    activationId: input.activationId,
    resigned: false,
    clamped: terms.termsHash === input.previousTermsHash ? [] : terms.clamped,
  });
  return {
    jti,
    kid: signer.kid,
    bundle,
    termsHash: terms.termsHash,
    expiresAt: fromNumericDate(window.exp),
    renewAfter: fromNumericDate(window.renewAfter),
    known: { license, kid: signer.kid, ceiling: signer.ceiling, terms },
  };
}

export async function resignLicenseDocument(
  deps: Deps,
  tx: Tx,
  input: {
    license: LicenseRow;
    activationId: string | null;
    bundle: string;
    termsHash: string;
    renewAfterFraction: number;
    version: string | null;
  },
): Promise<IssuedDocument> {
  const { license } = input;
  const scope = scopeOf(license);
  const previous = signedClaimsOf(input.bundle);
  const signer = await activeSigner(deps, tx, scope, license.resellerId, input.version);
  const exp = Math.min(previous.exp, numericDate(signer.exp), previous.iat + signer.ceiling.mdl);
  if (exp <= previous.iat) {
    throw new AppError("issuer_unavailable", defineMessage("the active issuer cannot sign this document again"));
  }
  const { iss: _iss, aud: _aud, mod: _mod, req: _req, jti: _jti, term, ...kept } = previous;
  const { limits, clamped } = signedLimits({
    plan: kept.limits,
    overrides: {},
    addons: {},
    ceiling: signer.ceiling.limits,
  });
  const features = featuresWithin(kept.features, signer.ceiling);
  const isNarrowed = clamped.length > 0 || features.length !== kept.features.length;
  const claims = { ...kept, ...(term.kind === "fixed" ? {} : { term }), features, limits };
  const termsHash = isNarrowed ? await termsHashOf(license.revision, claims) : input.termsHash;
  const now = deps.now();
  const jti = newId("doc_", now);
  const bundle = await signLicenseBundle(tx, signer, { ...claims, jti, exp });
  await tx.insert(licenseDocuments).values({
    jti,
    ...scope,
    licenseId: license.id,
    activationId: input.activationId,
    kid: signer.kid,
    termsHash,
    req: null,
    srcHost: srcHostOf(deps, previous.src),
    iat: fromNumericDate(previous.iat),
    exp: fromNumericDate(exp),
  });
  await recordIssued(tx, license, now, {
    jti,
    kid: signer.kid,
    activationId: input.activationId,
    resigned: true,
    clamped,
  });
  return {
    jti,
    kid: signer.kid,
    bundle,
    termsHash,
    expiresAt: fromNumericDate(exp),
    renewAfter: fromNumericDate(renewAfterSeconds(previous.iat, exp, input.renewAfterFraction)),
  };
}

export async function documentStatus(
  deps: Deps,
  tx: Tx,
  input: { license: LicenseRow; current: CurrentDocument; renewAfterFraction: number; version: string | null },
): Promise<DocumentStatus> {
  const { license, current } = input;
  const scope = scopeOf(license);
  const [document] = current.jti
    ? await tx
        .select()
        .from(licenseDocuments)
        .where(and(eq(licenseDocuments.vendorId, scope.vendorId), eq(licenseDocuments.jti, current.jti)))
    : [];
  if (!document || !current.kid || !current.termsHash || !current.bundle) {
    return { change: "missing", renewAfter: null };
  }
  if (await isIssuerRevoked(tx, scope, current.kid)) {
    return { change: "issuer_revoked", renewAfter: null };
  }
  const signer = await signerTermsForVersion(tx, scope, license.resellerId, input.version, deps.now());
  if (signer === "outdated") {
    return { change: null, renewAfter: null };
  }
  if (!signer || signer.kid !== current.kid || !isSignedBy(current.bundle, signer.rootKid)) {
    return { change: "kid", renewAfter: null };
  }
  const renewAfter = fromNumericDate(
    renewAfterSeconds(numericDate(document.iat), numericDate(document.exp), input.renewAfterFraction),
  );
  const terms = await documentTerms(deps, tx, license, signer.ceiling);
  const known = { license, kid: signer.kid, ceiling: signer.ceiling, terms };
  if (terms.src !== signedClaimsOf(current.bundle).src) {
    return { change: "src", renewAfter, known };
  }
  if (terms.termsHash !== current.termsHash) {
    return { change: "terms", renewAfter, known };
  }
  return { change: deps.now() >= renewAfter ? "renew" : null, renewAfter, known };
}
