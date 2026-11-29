import { distributionIssuers } from "@marquekey/db/enterprise/distribution";
import { resellerIssuers } from "@marquekey/db/enterprise/resellers";
import { issuerKeys, revokedIssuers } from "@marquekey/db/trust";
import { ISSUER_TYP } from "@marquekey/format/schemas";
import { type CertificateClaims, type CompositeJwk, parseCompactJws, type SigningKey } from "@marquekey/format/sign";
import { defineMessage } from "@marquekey/i18n";
import { newId } from "@marquekey/platform/ids";
import { testOrLive } from "@marquekey/platform/modes";
import { addSeconds, fromNumericDate, numericDate, SECONDS } from "@marquekey/platform/time";
import {
  type CertificatePolicy,
  generateKeyPair,
  issuerRequestFor,
  keyThumbprintOf,
  RESELLER_CAPABILITIES,
  RootSigningError,
  readCertificate,
  readIssuerRequest,
  reissueIssuerCertificate,
  resellerCertificatePolicy,
  type SignedCertificate,
  signIssuerCertificate,
} from "@marquekey/root-signing";
import { and, desc, eq, inArray, isNotNull, ne } from "drizzle-orm";
import { type KmsKeyRow, kmsSigningKey } from "../enterprise/kms/kms.signer.ts";
import type { Deps, TenantScope, Tx } from "../infra/context.ts";
import { AppError } from "../infra/errors.ts";
import { readVendorSettings } from "../infra/settings.ts";
import { activeRoots, coSignReseller, storeResellerSide } from "./trust.multiroot.ts";
import { publishAllRevocations, revokeKid } from "./trust.revocations.ts";
import {
  type Db,
  issuerJwk,
  keysOf,
  latestRevocation,
  type ModeRow,
  modeOf,
  openRoot,
  resellerIssuerAad,
  revokedOf,
  rootRequired,
  sealedSigningKey,
  sealFor,
} from "./trust.service.ts";
import { certifiedByRoot } from "./trust.sign.ts";

export type ResellerIssuerRow = typeof resellerIssuers.$inferSelect;

const RESELLER_ISSUER_VIEW = {
  vendorId: resellerIssuers.vendorId,
  productId: resellerIssuers.productId,
  mode: resellerIssuers.mode,
  resellerId: resellerIssuers.resellerId,
  kid: resellerIssuers.kid,
  publicKey: resellerIssuers.publicKey,
  certificate: resellerIssuers.certificate,
  cap: resellerIssuers.cap,
  nbf: resellerIssuers.nbf,
  exp: resellerIssuers.exp,
  status: resellerIssuers.status,
  createdAt: resellerIssuers.createdAt,
};

export type ResellerIssuerView = Omit<ResellerIssuerRow, "privateKeyEnc" | "kmsKeyId">;

export async function resellerIssuersOf(
  db: Db | Tx,
  vendorId: string,
  resellerIds: readonly string[],
): Promise<ResellerIssuerView[]> {
  return db
    .select(RESELLER_ISSUER_VIEW)
    .from(resellerIssuers)
    .where(and(eq(resellerIssuers.vendorId, vendorId), inArray(resellerIssuers.resellerId, [...resellerIds])))
    .orderBy(desc(resellerIssuers.createdAt), desc(resellerIssuers.kid));
}

export async function resellerIssuerOf(
  db: Db | Tx,
  scope: TenantScope,
  input: { resellerId: string; kid: string },
): Promise<ResellerIssuerView | undefined> {
  const [row] = await db
    .select(RESELLER_ISSUER_VIEW)
    .from(resellerIssuers)
    .where(and(issuersOf(scope, input.resellerId), eq(resellerIssuers.kid, input.kid)));
  return row;
}

export async function activeResellerIssuerOf(
  db: Db | Tx,
  scope: TenantScope,
  resellerId: string,
): Promise<ResellerIssuerView | undefined> {
  const [row] = await db
    .select(RESELLER_ISSUER_VIEW)
    .from(resellerIssuers)
    .where(and(issuersOf(scope, resellerId), eq(resellerIssuers.status, "active")))
    .orderBy(desc(resellerIssuers.exp))
    .limit(1);
  return row;
}

export type ResellerPolicy = Omit<CertificatePolicy, "cap">;

const FORBIDDEN_CAPABILITIES = new Set(["brand.sign", "artifact.sign"]);

interface ResellerKey {
  kid: string;
  jwk: CompositeJwk;
  signingKey: SigningKey;
}

function issuersOf(scope: TenantScope, resellerId: string) {
  return and(
    eq(resellerIssuers.vendorId, scope.vendorId),
    eq(resellerIssuers.productId, scope.productId),
    eq(resellerIssuers.mode, scope.mode),
    eq(resellerIssuers.resellerId, resellerId),
  );
}

function issuerWhere(scope: TenantScope, kid: string) {
  return and(
    eq(resellerIssuers.vendorId, scope.vendorId),
    eq(resellerIssuers.productId, scope.productId),
    eq(resellerIssuers.mode, scope.mode),
    eq(resellerIssuers.kid, kid),
  );
}

async function lifetimeOf(db: Db, vendorId: string) {
  const settings = await readVendorSettings(db, vendorId, [
    "resellers.certificateDefaultDays",
    "issuer.certificateGraceDays",
  ]);
  return {
    lifetimeSeconds: settings["resellers.certificateDefaultDays"] * SECONDS.day,
    graceSeconds: settings["issuer.certificateGraceDays"] * SECONDS.day,
  };
}

function wantOf(policy: ResellerPolicy) {
  return resellerCertificatePolicy(policy);
}

export async function createResellerIssuerKey(
  deps: Deps,
  tx: Tx,
  scope: TenantScope,
  resellerId: string,
  kmsKey: KmsKeyRow | null = null,
): Promise<ResellerKey> {
  const now = deps.now();
  const kid = newId("rsli_", now);
  const row = {
    ...scope,
    resellerId,
    kid,
    cap: [...RESELLER_CAPABILITIES],
    status: "pending" as const,
    createdAt: now,
  };
  if (kmsKey) {
    await tx.insert(resellerIssuers).values({ ...row, publicKey: kmsKey.publicKey, kmsKeyId: kmsKey.id });
    return {
      kid,
      jwk: issuerJwk(kmsKey),
      signingKey: await kmsSigningKey(deps, tx, scope.vendorId, kmsKey.id),
    };
  }
  const pair = await generateKeyPair();
  await tx.insert(resellerIssuers).values({
    ...row,
    publicKey: pair.jwk.pub,
    privateKeyEnc: await sealFor(deps, tx, scope.vendorId, pair.privateKey, resellerIssuerAad(scope, kid)),
  });
  return { kid, jwk: pair.jwk, signingKey: pair.signingKey };
}

export async function resellerIssuerKey(deps: Deps, db: Db, scope: TenantScope, row: ResellerIssuerRow) {
  return {
    kid: row.kid,
    jwk: issuerJwk(row),
    signingKey: await sealedSigningKey(deps, db, scope.vendorId, row, resellerIssuerAad(scope, row.kid)),
  };
}

export function resellerIssuerRequest(deps: Deps, scope: TenantScope, key: ResellerKey, policy: ResellerPolicy) {
  return issuerRequestFor({
    key,
    product: scope.productId,
    mode: testOrLive(scope.mode),
    sub: key.kid,
    want: wantOf(policy),
    now: numericDate(deps.now()),
  });
}

function distributionOf(scope: TenantScope) {
  return and(
    eq(distributionIssuers.vendorId, scope.vendorId),
    eq(distributionIssuers.productId, scope.productId),
    eq(distributionIssuers.mode, scope.mode),
  );
}

async function takenSubs(tx: Tx, scope: TenantScope) {
  const certified = await tx
    .select({ kid: resellerIssuers.kid, publicKey: resellerIssuers.publicKey })
    .from(resellerIssuers)
    .where(
      and(
        eq(resellerIssuers.vendorId, scope.vendorId),
        eq(resellerIssuers.productId, scope.productId),
        eq(resellerIssuers.mode, scope.mode),
        isNotNull(resellerIssuers.certificate),
      ),
    );
  const vendorKeys = [
    ...(await tx.select({ kid: issuerKeys.kid }).from(issuerKeys).where(keysOf(scope))),
    ...(await tx.select({ kid: distributionIssuers.kid }).from(distributionIssuers).where(distributionOf(scope))),
  ];
  const revoked = await tx.select({ kid: revokedIssuers.kid }).from(revokedIssuers).where(revokedOf(scope));
  return {
    certified: new Map<string, string | null>([
      ...vendorKeys.map((row): [string, string | null] => [row.kid, null]),
      ...(await Promise.all(
        certified.map(async (row): Promise<[string, string | null]> => [row.kid, await keyThumbprintOf(row.publicKey)]),
      )),
    ]),
    revoked: new Set(revoked.map((row) => row.kid)),
  };
}

async function storeCertificate(
  tx: Tx,
  scope: TenantScope,
  input: { resellerId: string; kid: string; token: string; claims: CertificateClaims },
) {
  await tx
    .update(resellerIssuers)
    .set({
      certificate: input.token,
      cap: input.claims.cap,
      nbf: fromNumericDate(input.claims.nbf),
      exp: fromNumericDate(input.claims.exp),
      status: "active",
    })
    .where(issuerWhere(scope, input.kid));
  await tx
    .update(resellerIssuers)
    .set({ status: "retired" })
    .where(
      and(issuersOf(scope, input.resellerId), eq(resellerIssuers.status, "active"), ne(resellerIssuers.kid, input.kid)),
    );
}

export async function signResellerRequest(
  deps: Deps,
  tx: Tx,
  scope: TenantScope,
  input: { resellerId: string; kid: string; request: string; policy: ResellerPolicy },
): Promise<SignedCertificate> {
  const modeRow = await modeOf(tx, scope, "update");
  const root = await openRoot(deps, tx, scope, modeRow);
  const now = deps.now();
  let signed: SignedCertificate;
  try {
    signed = await signIssuerCertificate(root.signer, {
      product: scope.productId,
      request: input.request,
      policy: resellerCertificatePolicy(input.policy),
      now: numericDate(now),
      ...(await lifetimeOf(tx, scope.vendorId)),
      ...(await takenSubs(tx, scope)),
      newSub: () => newId("rsli_", now),
      forceSub: true,
    });
  } catch (error) {
    if (error instanceof RootSigningError && error.code === "issuer_sub_taken") {
      throw new AppError("issuer_sub_taken", defineMessage("the issuer id {kid} is already certified"), {
        kid: input.kid,
      });
    }
    throw error;
  }
  await storeCertificate(tx, scope, { resellerId: input.resellerId, kid: input.kid, ...signed });
  await coSignReseller(deps, tx, scope, modeRow, { kid: input.kid, token: signed.token });
  return signed;
}

export async function certifyResellerKey(
  deps: Deps,
  tx: Tx,
  scope: TenantScope,
  input: { resellerId: string; key: ResellerKey; policy: ResellerPolicy },
): Promise<SignedCertificate> {
  return signResellerRequest(deps, tx, scope, {
    resellerId: input.resellerId,
    kid: input.key.kid,
    request: await resellerIssuerRequest(deps, scope, input.key, input.policy),
    policy: input.policy,
  });
}

function invalidResellerRequest() {
  return new AppError(
    "invalid_request",
    defineMessage("request: this is not an issuer request of this product and mode with its issuer id"),
    {},
    { setting: "request" },
  );
}

export async function readResellerRequest(deps: Deps, scope: TenantScope, request: string) {
  const claims = await readIssuerRequest(request, {
    product: scope.productId,
    mode: testOrLive(scope.mode),
    now: numericDate(deps.now()),
  }).catch(() => {
    throw invalidResellerRequest();
  });
  if (claims.sub === undefined) {
    throw invalidResellerRequest();
  }
  return { kid: claims.sub, publicKey: claims.jwk.pub };
}

export async function registerServerIssuer(
  deps: Deps,
  tx: Tx,
  scope: TenantScope,
  input: { resellerId: string; kid: string; publicKey: string },
) {
  const [taken] = await tx
    .select({ kid: issuerKeys.kid })
    .from(issuerKeys)
    .where(and(keysOf(scope), eq(issuerKeys.kid, input.kid)));
  const [distribution] = await tx
    .select({ kid: distributionIssuers.kid })
    .from(distributionIssuers)
    .where(and(distributionOf(scope), eq(distributionIssuers.kid, input.kid)));
  const [known] = await tx.select().from(resellerIssuers).where(issuerWhere(scope, input.kid));
  const isOther = known && (known.resellerId !== input.resellerId || known.publicKey !== input.publicKey);
  if (taken || distribution || isOther) {
    throw new AppError("issuer_sub_taken", defineMessage("the issuer id {kid} is already certified"), {
      kid: input.kid,
    });
  }
  if (known?.status === "revoked" || known?.status === "retired") {
    throw new AppError("key_retired", defineMessage("the issuer key {kid} is retired"), { kid: input.kid });
  }
  if (!known) {
    await tx.insert(resellerIssuers).values({
      ...scope,
      resellerId: input.resellerId,
      kid: input.kid,
      publicKey: input.publicKey,
      cap: [...RESELLER_CAPABILITIES],
      status: "pending",
      createdAt: deps.now(),
    });
  }
}

export async function reissueServerCertificate(
  deps: Deps,
  tx: Tx,
  scope: TenantScope,
  input: { row: ResellerIssuerRow; policy: ResellerPolicy },
): Promise<SignedCertificate> {
  const modeRow = await modeOf(tx, scope, "update");
  const root = await openRoot(deps, tx, scope, modeRow);
  const signed = await reissueIssuerCertificate(root.signer, {
    product: scope.productId,
    sub: input.row.kid,
    jwk: issuerJwk(input.row),
    policy: wantOf(input.policy),
    now: numericDate(deps.now()),
    ...(await lifetimeOf(tx, scope.vendorId)),
  });
  await storeCertificate(tx, scope, { resellerId: input.row.resellerId, kid: input.row.kid, ...signed });
  await coSignReseller(deps, tx, scope, modeRow, { kid: input.row.kid, token: signed.token });
  return signed;
}

export function revocationReachOf(row: Pick<ResellerIssuerRow, "certificate" | "exp">): Date | null {
  if (!row.certificate || !row.exp) {
    return null;
  }
  const { grace } = parseCompactJws(row.certificate, ISSUER_TYP).payload;
  return addSeconds(row.exp, Number(grace));
}

function invalidCertificate() {
  return new AppError(
    "invalid_certificate",
    defineMessage("the certificate cannot be installed: it is not a root certificate for this reseller issuer"),
  );
}

async function signedByActiveRoot(tx: Tx, scope: TenantScope, modeRow: ModeRow, token: string, now: Date) {
  const candidates = await activeRoots(tx, scope, modeRow);
  if (candidates.length === 0) {
    throw rootRequired();
  }
  for (const root of candidates) {
    const claims = await readCertificate(token, {
      product: scope.productId,
      publicKey: root.publicKey,
      now: numericDate(now),
    }).catch(() => null);
    if (claims) {
      return { root, claims };
    }
  }
  throw invalidCertificate();
}

export async function installResellerCertificate(
  deps: Deps,
  tx: Tx,
  scope: TenantScope,
  input: { row: ResellerIssuerView; token: string },
): Promise<CertificateClaims> {
  const modeRow = await modeOf(tx, scope, "update");
  const now = deps.now();
  const { root, claims } = await signedByActiveRoot(tx, scope, modeRow, input.token, now);
  const isOther =
    claims.sub !== input.row.kid ||
    claims.cnf.jwk.pub !== input.row.publicKey ||
    claims.mod !== testOrLive(scope.mode) ||
    claims.cap.some((capability) => FORBIDDEN_CAPABILITIES.has(capability)) ||
    fromNumericDate(claims.exp) <= now ||
    fromNumericDate(claims.nbf) > now;
  if (isOther || input.row.status === "revoked" || input.row.status === "retired") {
    throw invalidCertificate();
  }
  if (root.id !== modeRow.rootId && input.row.certificate !== null) {
    await storeResellerSide(tx, scope, {
      kid: input.row.kid,
      rootId: root.id,
      token: input.token,
      nbf: fromNumericDate(claims.nbf),
      exp: fromNumericDate(claims.exp),
      at: now,
    });
    return claims;
  }
  await storeCertificate(tx, scope, {
    resellerId: input.row.resellerId,
    kid: input.row.kid,
    token: input.token,
    claims,
  });
  return claims;
}

export async function revokeResellerKid(deps: Deps, tx: Tx, scope: TenantScope, row: ResellerIssuerView) {
  const modeRow = await modeOf(tx, scope, "update");
  const certified = row.certificate && row.nbf ? await certifiedByRoot(tx, scope, row.certificate, row.nbf) : null;
  const rootId = certified?.rootId ?? modeRow.rootId;
  if (!rootId) {
    throw rootRequired();
  }
  const now = deps.now();
  const isNew = await revokeKid(tx, scope, { rootId, kid: row.kid, at: now });
  if (modeRow.trustMode !== "simple") {
    return { seq: null };
  }
  if (!isNew) {
    return { seq: (await latestRevocation(tx, scope, rootId))?.seq ?? null };
  }
  return { seq: await publishAllRevocations(deps, tx, scope, modeRow, rootId) };
}
