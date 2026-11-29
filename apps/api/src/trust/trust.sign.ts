import { resellerIssuers } from "@marquekey/db/enterprise/resellers";
import { resellers } from "@marquekey/db/resellers";
import { issuerCertificates, issuerKeys, revokedIssuers, roots } from "@marquekey/db/trust";
import { ISSUER_TYP, LICENSE_TYP } from "@marquekey/format/schemas";
import {
  type CertificateClaims,
  formatBundle,
  type LicenseInput,
  parseBundle,
  parseCompactJws,
  type SigningKey,
  signLicense,
} from "@marquekey/format/sign";
import { defineMessage } from "@marquekey/i18n";
import { testOrLive } from "@marquekey/platform/modes";
import { fromNumericDate, numericDate } from "@marquekey/platform/time";
import { readCertificate, rootKidOf } from "@marquekey/root-signing";
import { and, desc, eq, inArray, isNotNull } from "drizzle-orm";
import { z } from "zod";
import type { Deps, TenantScope, Tx } from "../infra/context.ts";
import { AppError } from "../infra/errors.ts";
import { ceilingOf, currentCertificate, promoteScheduled } from "./trust.certificates.ts";
import {
  activeRoots,
  certificateForVersion,
  issuerOfCertificate,
  type RootCertificate,
  resellerCertificates,
  vendorCertificates,
} from "./trust.multiroot.ts";
import {
  assertSigningActive,
  type CertificateCeiling,
  certificateCeilingSchema,
  type Db,
  issuerSigningKey,
  issuerUnavailable,
  keysOf,
  latestRevocation,
  type ModeRow,
  modeOf,
  resellerIssuerAad,
  revokedOf,
  sealedSigningKey,
} from "./trust.service.ts";

export type LicenseLeaf = Omit<LicenseInput, "iss" | "aud" | "mod">;

export interface Signer {
  publicKey(): Promise<string>;
  sign(message: Uint8Array): Promise<Uint8Array>;
}

export interface SignerTerms {
  kid: string;
  ceiling: CertificateCeiling;
  exp: Date;
}

export interface VersionedSignerTerms extends SignerTerms {
  rootKid: string;
}

export interface ActiveSigner {
  scope: TenantScope;
  resellerId: string | null;
  kid: string;
  rootId: string;
  key: Signer;
  certificate: string;
  ceiling: CertificateCeiling;
  exp: Date;
}

export type CeilingTerms = Pick<CertificateCeiling, "features" | "limits" | "mac">;

const resellerCeilingSchema = z.object({
  features: z.array(z.string()),
  limits: z.record(z.string(), z.number().int().nonnegative()),
  mac: z.number().int().nonnegative().optional(),
});

export function keyEncryptionSigner(publicKey: string, signingKey: SigningKey): Signer {
  return {
    publicKey: async () => publicKey,
    sign: async (message) =>
      typeof signingKey === "function"
        ? signingKey(message)
        : new Uint8Array(await crypto.subtle.sign("Ed25519", signingKey, new Uint8Array(message))),
  };
}

function outdatedVersion() {
  return new AppError(
    "issuer_unavailable",
    defineMessage("no root that this version of the app knows still signs; update the app"),
  );
}

function resellerCertificateMissing() {
  return new AppError(
    "reseller_certificate_missing",
    defineMessage("the reseller has no active issuer certified by the root of this product"),
  );
}

async function activeResellerIssuer(db: Db, scope: TenantScope, resellerId: string) {
  const [row] = await db
    .select({ issuer: resellerIssuers })
    .from(resellerIssuers)
    .innerJoin(
      resellers,
      and(
        eq(resellers.vendorId, resellerIssuers.vendorId),
        eq(resellers.productId, resellerIssuers.productId),
        eq(resellers.mode, resellerIssuers.mode),
        eq(resellers.id, resellerIssuers.resellerId),
      ),
    )
    .where(
      and(
        eq(resellerIssuers.vendorId, scope.vendorId),
        eq(resellerIssuers.productId, scope.productId),
        eq(resellerIssuers.mode, scope.mode),
        eq(resellerIssuers.resellerId, resellerId),
        eq(resellerIssuers.status, "active"),
        eq(resellers.topology, "tenant"),
      ),
    )
    .orderBy(desc(resellerIssuers.createdAt), desc(resellerIssuers.kid))
    .limit(1);
  return row?.issuer ?? null;
}

export async function certifiedByRoot(db: Db, scope: TenantScope, token: string, now: Date) {
  const candidates = await db
    .select({ id: roots.id, publicKey: roots.publicKey })
    .from(roots)
    .where(
      and(
        eq(roots.vendorId, scope.vendorId),
        eq(roots.productId, scope.productId),
        eq(roots.mode, scope.mode),
        inArray(roots.status, ["active", "retired"]),
      ),
    );
  for (const root of candidates) {
    const claims = await readCertificate(token, {
      product: scope.productId,
      publicKey: root.publicKey,
      now: numericDate(now),
    }).catch(() => null);
    if (claims) {
      return { rootId: root.id, claims };
    }
  }
  return null;
}

function isCertificateOf(claims: CertificateClaims, scope: TenantScope, issuer: { kid: string; publicKey: string }) {
  return (
    claims.aud === scope.productId &&
    claims.mod === testOrLive(scope.mode) &&
    claims.sub === issuer.kid &&
    claims.cnf.jwk.x === issuer.publicKey
  );
}

async function activeResellerSigner(
  deps: Deps,
  tx: Tx,
  scope: TenantScope,
  resellerId: string,
  version: string | null | undefined,
): Promise<ActiveSigner> {
  const issuer = await activeResellerIssuer(tx, scope, resellerId);
  if (!issuer?.certificate) {
    throw resellerCertificateMissing();
  }
  const now = deps.now();
  if (await isIssuerRevoked(tx, scope, issuer.kid)) {
    throw issuerUnavailable();
  }
  const order = await activeRoots(tx, scope, await modeOf(tx, scope, "none"));
  const certificates = await resellerCertificates(tx, scope, issuer);
  const chosen = certificateForVersion(order, certificates, version, now);
  if (!chosen && certificates.some((row) => row.exp > now)) {
    throw outdatedVersion();
  }
  const certified = await certifiedByRoot(tx, scope, chosen?.token ?? issuer.certificate, now);
  if (!certified || !isCertificateOf(certified.claims, scope, issuer)) {
    throw issuerUnavailable();
  }
  const exp = fromNumericDate(certified.claims.exp);
  if (exp <= now || fromNumericDate(certified.claims.nbf) > now) {
    throw issuerUnavailable();
  }
  const signingKey = await sealedSigningKey(deps, tx, scope.vendorId, issuer, resellerIssuerAad(scope, issuer.kid));
  return {
    scope,
    resellerId,
    kid: issuer.kid,
    rootId: certified.rootId,
    key: keyEncryptionSigner(issuer.publicKey, signingKey),
    certificate: chosen?.token ?? issuer.certificate,
    ceiling: ceilingOf(certified.claims),
    exp,
  };
}

export async function activeSigner(
  deps: Deps,
  tx: Tx,
  scope: TenantScope,
  resellerId: string | null,
  version?: string | null,
): Promise<ActiveSigner> {
  await assertSigningActive(tx);
  if (resellerId !== null) {
    return activeResellerSigner(deps, tx, scope, resellerId, version);
  }
  const modeRow = await modeOf(tx, scope, "share");
  const kid = modeRow.activeIssuerKid;
  if (!kid) {
    throw issuerUnavailable();
  }
  await promoteScheduled(deps, tx, scope, kid);
  const [key] = await tx
    .select()
    .from(issuerKeys)
    .where(and(keysOf(scope), eq(issuerKeys.kid, kid)));
  const certificates = await vendorCertificates(tx, scope, kid);
  const now = deps.now();
  const certificate = certificateForVersion(await activeRoots(tx, scope, modeRow), certificates, version, now);
  if (key?.status !== "active") {
    throw issuerUnavailable();
  }
  if (!certificate) {
    throw certificates.some((row) => row.exp > now) ? outdatedVersion() : issuerUnavailable();
  }
  return {
    scope,
    resellerId: null,
    kid,
    rootId: certificate.rootId,
    key: keyEncryptionSigner(key.publicKey, await issuerSigningKey(deps, tx, scope, key)),
    certificate: certificate.token,
    ceiling: certificateCeilingSchema.parse(certificate.ceiling),
    exp: certificate.exp,
  };
}

async function resellerSignerTerms(db: Db, scope: TenantScope, resellerId: string): Promise<SignerTerms | null> {
  const issuer = await activeResellerIssuer(db, scope, resellerId);
  if (!issuer?.certificate || !issuer.exp) {
    return null;
  }
  const { payload } = parseCompactJws(issuer.certificate, ISSUER_TYP);
  return { kid: issuer.kid, ceiling: certificateCeilingSchema.parse(payload), exp: issuer.exp };
}

async function vendorSignerTerms(db: Db, scope: TenantScope, modeRow: ModeRow): Promise<SignerTerms | null> {
  const kid = modeRow.activeIssuerKid;
  const certificate = kid ? await currentCertificate(db, scope, kid) : null;
  if (!kid || !certificate) {
    return null;
  }
  return { kid, ceiling: certificateCeilingSchema.parse(certificate.ceiling), exp: certificate.exp };
}

export async function currentSignerTerms(
  db: Db,
  scope: TenantScope,
  resellerId: string | null,
): Promise<SignerTerms | null> {
  return resellerId === null
    ? vendorSignerTerms(db, scope, await modeOf(db, scope, "none"))
    : resellerSignerTerms(db, scope, resellerId);
}

export async function lastKnownCeiling(
  db: Db,
  scope: TenantScope,
  resellerId: string | null,
): Promise<CertificateCeiling | null> {
  if (resellerId !== null) {
    const [row] = await db
      .select({ certificate: resellerIssuers.certificate })
      .from(resellerIssuers)
      .where(
        and(
          eq(resellerIssuers.vendorId, scope.vendorId),
          eq(resellerIssuers.productId, scope.productId),
          eq(resellerIssuers.mode, scope.mode),
          eq(resellerIssuers.resellerId, resellerId),
          isNotNull(resellerIssuers.certificate),
        ),
      )
      .orderBy(desc(resellerIssuers.exp), desc(resellerIssuers.kid))
      .limit(1);
    return row?.certificate
      ? certificateCeilingSchema.parse(parseCompactJws(row.certificate, ISSUER_TYP).payload)
      : null;
  }
  const [row] = await db
    .select({ ceiling: issuerCertificates.ceiling })
    .from(issuerCertificates)
    .where(
      and(
        eq(issuerCertificates.vendorId, scope.vendorId),
        eq(issuerCertificates.productId, scope.productId),
        eq(issuerCertificates.mode, scope.mode),
        eq(issuerCertificates.scheduled, false),
      ),
    )
    .orderBy(desc(issuerCertificates.installedAt), desc(issuerCertificates.id))
    .limit(1);
  return row ? certificateCeilingSchema.parse(row.ceiling) : null;
}

function rootKidOfBundle(bundle: string): string {
  return issuerOfCertificate(parseBundle(bundle, LICENSE_TYP).certificate);
}

export function isSignedBy(bundle: string, rootKid: string): boolean {
  return rootKidOfBundle(bundle) === rootKid;
}

export async function revocationForBundle(db: Db, scope: TenantScope, bundle: string): Promise<string | null> {
  const iss = rootKidOfBundle(bundle);
  const candidates = await db
    .select({ id: roots.id, publicKey: roots.publicKey })
    .from(roots)
    .where(
      and(
        eq(roots.vendorId, scope.vendorId),
        eq(roots.productId, scope.productId),
        eq(roots.mode, scope.mode),
        inArray(roots.status, ["active", "retired"]),
      ),
    );
  for (const root of candidates) {
    if ((await rootKidOf(root.publicKey)) === iss) {
      return (await latestRevocation(db, scope, root.id))?.token ?? null;
    }
  }
  return null;
}

async function certificatesFor(db: Db, scope: TenantScope, resellerId: string | null, kid: string) {
  if (resellerId === null) {
    return vendorCertificates(db, scope, kid);
  }
  const issuer = await activeResellerIssuer(db, scope, resellerId);
  return issuer ? resellerCertificates(db, scope, issuer) : [];
}

function ceilingOfCertificate(certificate: RootCertificate): CertificateCeiling {
  if ("ceiling" in certificate) {
    return certificateCeilingSchema.parse(certificate.ceiling);
  }
  return certificateCeilingSchema.parse(parseCompactJws(certificate.token, ISSUER_TYP).payload);
}

export async function signerMaxActivations(
  db: Db,
  scope: TenantScope,
  resellerId: string | null,
  now: Date,
): Promise<number> {
  const terms = await currentSignerTerms(db, scope, resellerId);
  if (!terms) {
    return Number.POSITIVE_INFINITY;
  }
  const certificates = await certificatesFor(db, scope, resellerId, terms.kid);
  const macs = certificates.filter((row) => row.exp > now).map((row) => ceilingOfCertificate(row).mac);
  return Math.min(terms.ceiling.mac, ...macs);
}

export async function signerTermsForVersion(
  db: Db,
  scope: TenantScope,
  resellerId: string | null,
  version: string | null,
  now: Date,
): Promise<VersionedSignerTerms | "outdated" | null> {
  const vendorMode = resellerId === null ? await modeOf(db, scope, "none") : null;
  const terms = vendorMode
    ? await vendorSignerTerms(db, scope, vendorMode)
    : await currentSignerTerms(db, scope, resellerId);
  if (!terms) {
    return null;
  }
  const order = await activeRoots(db, scope, vendorMode ?? (await modeOf(db, scope, "none")));
  const certificates = await certificatesFor(db, scope, resellerId, terms.kid);
  const chosen = certificateForVersion(order, certificates, version, now);
  if (!chosen) {
    return "outdated";
  }
  return { ...terms, ceiling: ceilingOfCertificate(chosen), rootKid: issuerOfCertificate(chosen.token) };
}

export async function resellerCeilings(db: Db, scope: TenantScope, resellerId: string): Promise<CeilingTerms[]> {
  const [reseller] = await db
    .select({ ceiling: resellers.ceiling })
    .from(resellers)
    .where(
      and(
        eq(resellers.vendorId, scope.vendorId),
        eq(resellers.productId, scope.productId),
        eq(resellers.mode, scope.mode),
        eq(resellers.id, resellerId),
      ),
    );
  if (!reseller) {
    throw resellerCertificateMissing();
  }
  const declared = resellerCeilingSchema.parse(reseller.ceiling);
  const current = await currentSignerTerms(db, scope, resellerId);
  return [
    { features: declared.features, limits: declared.limits, mac: declared.mac ?? Number.POSITIVE_INFINITY },
    ...(current ? [current.ceiling] : []),
  ];
}

export async function isIssuerRevoked(db: Db, scope: TenantScope, kid: string): Promise<boolean> {
  const [row] = await db
    .select({ kid: revokedIssuers.kid })
    .from(revokedIssuers)
    .where(and(revokedOf(scope), eq(revokedIssuers.kid, kid)))
    .limit(1);
  return row !== undefined;
}

export async function signLicenseBundle(tx: Tx, signer: ActiveSigner, leaf: LicenseLeaf) {
  const { scope } = signer;
  const token = await signLicense(
    { ...leaf, iss: signer.kid, aud: scope.productId, mod: testOrLive(scope.mode) },
    (message) => signer.key.sign(message),
  );
  const revocation = (await latestRevocation(tx, scope, signer.rootId))?.token;
  return formatBundle({
    leafTyp: "license+jwt",
    certificate: signer.certificate,
    leaf: token,
    ...(revocation === undefined ? {} : { revocation }),
  });
}
