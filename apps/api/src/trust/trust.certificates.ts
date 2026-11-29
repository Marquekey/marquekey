import { productModes } from "@marquekey/db/products";
import { issuerCertificates, issuerKeys, revokedIssuers } from "@marquekey/db/trust";
import type { CertificateClaims, CompositeJwk, SigningKey as FormatSigningKey } from "@marquekey/format/sign";
import { defineMessage } from "@marquekey/i18n";
import { newId } from "@marquekey/platform/ids";
import { testOrLive } from "@marquekey/platform/modes";
import { fromNumericDate, numericDate, SECONDS } from "@marquekey/platform/time";
import {
  type CertificatePolicy,
  generateKeyPair,
  issuerPolicy,
  issuerRequestFor,
  RootSigningError,
  readCertificate,
  type SignedCertificate,
  signIssuerCertificate,
} from "@marquekey/root-signing";
import { and, desc, eq, ne, sql } from "drizzle-orm";
import { recordEvent } from "../audit/audit.service.ts";
import { offlineCeilingSeconds } from "../enterprise/airgap-documents/airgap-documents.service.ts";
import { type KmsKeyRow, kmsSigningKey } from "../enterprise/kms/kms.signer.ts";
import { type Actor, actorOf, type Deps, type Principal, type TenantScope, type Tx } from "../infra/context.ts";
import { AppError } from "../infra/errors.ts";
import { readVendorSettings } from "../infra/settings.ts";
import { assertOwnerProof } from "../sessions/sessions.service.ts";
import { activeRoots, otherServingRoots, reissueFor } from "./trust.multiroot.ts";
import {
  type CertificateCeiling,
  type CertificateRow,
  certificatesOf,
  certifiedKids,
  type Db,
  eventOf,
  issuerJwk,
  issuerKeyAad,
  issuerSigningKey,
  issuerThumbprintsOf,
  type KeyRow,
  keyOf,
  keyScope,
  keysOf,
  modeOf,
  type OpenRoot,
  type RootRow,
  revokedOf,
  rootRequired,
  sealFor,
  setModeTrust,
  writableModeOf,
} from "./trust.service.ts";

interface SigningKey {
  kid: string;
  jwk: CompositeJwk;
  signingKey: FormatSigningKey;
}

async function certificatePolicy(deps: Deps, db: Db, vendorId: string) {
  const settings = await readVendorSettings(db, vendorId, [
    "issuer.certificateDays",
    "issuer.certificateGraceDays",
    "issuer.maxDocumentDays",
  ]);
  return {
    policy: {
      ...issuerPolicy(settings["issuer.maxDocumentDays"]),
      mdl: await offlineCeilingSeconds({ ...deps, db }, vendorId),
    },
    lifetimeSeconds: settings["issuer.certificateDays"] * SECONDS.day,
    graceSeconds: settings["issuer.certificateGraceDays"] * SECONDS.day,
  };
}

function wantOf(policy: CertificatePolicy) {
  return { cap: policy.cap, features: policy.features, limits: policy.limits, mdl: policy.mdl, mac: policy.mac };
}

async function certifiedSubs(tx: Tx, scope: TenantScope, root: OpenRoot["row"]) {
  const revoked = await tx
    .select({ kid: revokedIssuers.kid })
    .from(revokedIssuers)
    .where(and(revokedOf(scope), eq(revokedIssuers.rootId, root.id)));
  const own = await certifiedKids(tx, scope, root.id);
  const keys = await issuerThumbprintsOf(tx, scope, own);
  const subs = new Map<string, string | null>(root.certifiedSubs.map((sub) => [sub, null]));
  for (const kid of own) {
    subs.set(kid, keys.get(kid) ?? null);
  }
  return { certified: subs, revoked: new Set(revoked.map((row) => row.kid)) };
}

async function deleteScheduled(tx: Tx, scope: TenantScope, kid: string) {
  await tx.delete(issuerCertificates).where(and(certificatesOf(scope, kid), eq(issuerCertificates.scheduled, true)));
}

export function ceilingOf(claims: CertificateClaims): CertificateCeiling {
  const { cap, features, limits, mdl, mac, grace } = claims;
  return { cap, features, limits, mdl, mac, grace };
}

export async function storeCertificate(
  tx: Tx,
  scope: TenantScope,
  input: { kid: string; rootId: string; token: string; claims: CertificateClaims; scheduled: boolean; at: Date },
) {
  await tx.insert(issuerCertificates).values({
    id: newId("icrt_", input.at),
    ...scope,
    kid: input.kid,
    rootId: input.rootId,
    token: input.token,
    nbf: fromNumericDate(input.claims.nbf),
    exp: fromNumericDate(input.claims.exp),
    ceiling: { ...ceilingOf(input.claims) },
    scheduled: input.scheduled,
    installedAt: input.scheduled ? null : input.at,
    createdAt: input.at,
  });
}

export async function recordInstalled(
  tx: Tx,
  actor: Actor,
  scope: TenantScope,
  input: { kid: string; claims: CertificateClaims; scheduled: boolean; at: Date },
) {
  await recordEvent(tx, actor, {
    action: "issuer.certificate_installed",
    ...eventOf(scope, input.at),
    data: {
      kid: input.kid,
      root: input.claims.iss,
      nbf: input.claims.nbf,
      exp: input.claims.exp,
      scheduled: input.scheduled,
    },
  });
}

export async function signForKey(
  deps: Deps,
  tx: Tx,
  scope: TenantScope,
  root: OpenRoot,
  key: SigningKey,
): Promise<SignedCertificate> {
  const now = deps.now();
  const { policy, lifetimeSeconds, graceSeconds } = await certificatePolicy(deps, tx, scope.vendorId);
  const request = await issuerRequestFor({
    key,
    product: scope.productId,
    mode: testOrLive(scope.mode),
    sub: key.kid,
    want: wantOf(policy),
    now: numericDate(now),
  });
  let signed: SignedCertificate;
  try {
    signed = await signIssuerCertificate(root.signer, {
      product: scope.productId,
      request,
      policy,
      now: numericDate(now),
      lifetimeSeconds,
      graceSeconds,
      ...(await certifiedSubs(tx, scope, root.row)),
      newSub: () => newId("iss_", now),
      forceSub: true,
    });
  } catch (error) {
    if (error instanceof RootSigningError && error.code === "issuer_sub_taken") {
      throw new AppError("issuer_sub_taken", defineMessage("the issuer id {kid} is already certified"), {
        kid: key.kid,
      });
    }
    throw error;
  }
  await deleteScheduled(tx, scope, key.kid);
  await storeCertificate(tx, scope, {
    kid: key.kid,
    rootId: root.row.id,
    token: signed.token,
    claims: signed.claims,
    scheduled: false,
    at: now,
  });
  return signed;
}

async function newIssuerSecret(deps: Deps, tx: Tx, scope: TenantScope, kid: string, kmsKey: KmsKeyRow | null) {
  if (kmsKey) {
    const signingKey = await kmsSigningKey(deps, tx, scope.vendorId, kmsKey.id);
    return { x: kmsKey.publicKey, values: { privateKeyEnc: null, kmsKeyId: kmsKey.id }, signingKey };
  }
  const pair = await generateKeyPair();
  const privateKeyEnc = await sealFor(deps, tx, scope.vendorId, pair.privateKey, issuerKeyAad(scope, kid));
  return { x: pair.jwk.pub, values: { privateKeyEnc, kmsKeyId: null }, signingKey: pair.signingKey };
}

export async function createIssuerKey(
  deps: Deps,
  tx: Tx,
  actor: Actor,
  scope: TenantScope,
  kmsKey: KmsKeyRow | null = null,
): Promise<SigningKey> {
  const now = deps.now();
  const kid = newId("iss_", now);
  const secret = await newIssuerSecret(deps, tx, scope, kid, kmsKey);
  await tx.insert(issuerKeys).values({
    ...scope,
    kid,
    publicKey: secret.x,
    ...secret.values,
    status: "pending",
    createdAt: now,
  });
  await recordEvent(tx, actor, { action: "issuer.key_created", ...eventOf(scope, now), data: { kid } });
  return { kid, jwk: issuerJwk({ publicKey: secret.x }), signingKey: secret.signingKey };
}

async function activateKey(deps: Deps, tx: Tx, actor: Actor, scope: TenantScope, kid: string) {
  const [previous] = await tx
    .update(issuerKeys)
    .set({ status: "retired" })
    .where(and(keysOf(scope), eq(issuerKeys.status, "active"), ne(issuerKeys.kid, kid)))
    .returning({ kid: issuerKeys.kid });
  await tx
    .update(issuerKeys)
    .set({ status: "active" })
    .where(and(keysOf(scope), eq(issuerKeys.kid, kid)));
  await setModeTrust(tx, scope, { activeIssuerKid: kid });
  await recordEvent(tx, actor, {
    action: "issuer.rotated",
    ...eventOf(scope, deps.now()),
    data: { kid, previousKid: previous?.kid ?? null },
  });
}

export async function certifyNewIssuer(
  deps: Deps,
  tx: Tx,
  actor: Actor,
  scope: TenantScope,
  root: OpenRoot,
  kmsKey: KmsKeyRow | null = null,
) {
  const key = await createIssuerKey(deps, tx, actor, scope, kmsKey);
  const signed = await signForKey(deps, tx, scope, root, key);
  await recordInstalled(tx, actor, scope, { kid: key.kid, claims: signed.claims, scheduled: false, at: deps.now() });
  await activateKey(deps, tx, actor, scope, key.kid);
  await coSignIssuer(deps, tx, scope, root.row.id, { kid: key.kid, token: signed.token });
  return key.kid;
}

async function coSignIssuer(
  deps: Deps,
  tx: Tx,
  scope: TenantScope,
  rootId: string,
  input: { kid: string; token: string },
) {
  for (const other of await otherServingRoots(deps, tx, scope, { rootId })) {
    await renewForRoot(deps, tx, scope, other, input);
  }
}

export async function renewForRoot(
  deps: Deps,
  tx: Tx,
  scope: TenantScope,
  root: OpenRoot,
  input: { kid: string; token: string },
) {
  const at = deps.now();
  const signed = await reissueFor(root, scope, input.token, at);
  await storeCertificate(tx, scope, {
    kid: input.kid,
    rootId: root.row.id,
    token: signed.token,
    claims: signed.claims,
    scheduled: false,
    at,
  });
  await recordInstalled(tx, { type: "system" }, scope, { kid: input.kid, claims: signed.claims, scheduled: false, at });
}

export async function currentCertificate(db: Db, scope: TenantScope, kid: string): Promise<CertificateRow | null> {
  const [row] = await db
    .select()
    .from(issuerCertificates)
    .where(and(certificatesOf(scope, kid), eq(issuerCertificates.scheduled, false)))
    .orderBy(
      sql`${issuerCertificates.rootId} = (select ${productModes.rootId} from ${productModes} where ${productModes.vendorId} = ${scope.vendorId} and ${productModes.productId} = ${scope.productId} and ${productModes.mode} = ${scope.mode}) desc nulls last`,
      desc(issuerCertificates.installedAt),
      desc(issuerCertificates.id),
    )
    .limit(1);
  return row ?? null;
}

export async function scheduledCertificate(db: Db, scope: TenantScope, kid: string): Promise<CertificateRow | null> {
  const [row] = await db
    .select()
    .from(issuerCertificates)
    .where(and(certificatesOf(scope, kid), eq(issuerCertificates.scheduled, true)));
  return row ?? null;
}

export async function promoteScheduled(deps: Deps, tx: Tx, scope: TenantScope, kid: string) {
  const scheduled = await scheduledCertificate(tx, scope, kid);
  const now = deps.now();
  if (!scheduled || scheduled.nbf > now) {
    return;
  }
  const [promoted] = await tx
    .update(issuerCertificates)
    .set({ scheduled: false, installedAt: now })
    .where(and(eq(issuerCertificates.id, scheduled.id), eq(issuerCertificates.scheduled, true)))
    .returning({ id: issuerCertificates.id });
  if (promoted) {
    await recordEvent(
      tx,
      { type: "system" },
      {
        action: "issuer.certificate_promoted",
        ...eventOf(scope, now),
        data: { kid, exp: numericDate(scheduled.exp) },
      },
    );
  }
}

const IMPORTED_ISSUER_CAPABILITIES: CertificatePolicy["cap"] = ["license.issue", "report.sign"];

export async function issuerRequestOf(deps: Deps, scope: TenantScope, key: KeyRow) {
  const signingKey = await issuerSigningKey(deps, deps.db, scope, key);
  const { policy } = await certificatePolicy(deps, deps.db, scope.vendorId);
  const mode = await modeOf(deps.db, scope, "none");
  const want = wantOf(policy);
  return issuerRequestFor({
    key: { jwk: issuerJwk(key), signingKey },
    product: scope.productId,
    mode: testOrLive(scope.mode),
    sub: key.kid,
    want: mode.packageGeneratedAt === null ? want : { ...want, cap: IMPORTED_ISSUER_CAPABILITIES },
    now: numericDate(deps.now()),
  });
}

const CERTIFICATE_ERRORS = {
  unsigned: defineMessage("the certificate cannot be installed: it is not signed by the root of this product and mode"),
  otherKey: defineMessage("the certificate cannot be installed: it certifies another issuer key"),
  expired: defineMessage("the certificate cannot be installed: it already expired"),
  notYetValid: defineMessage("the certificate cannot be installed: it is not valid yet"),
  gap: defineMessage(
    "the certificate cannot be installed: the renewal would start after the current certificate expires",
  ),
} as const;

function invalidCertificate(cause: keyof typeof CERTIFICATE_ERRORS) {
  return new AppError("invalid_certificate", CERTIFICATE_ERRORS[cause]);
}

type InstallableKey = Pick<KeyRow, "kid" | "status" | "publicKey">;

export async function installableKeyOf(
  db: Db | Tx,
  scope: TenantScope,
  kid: string,
): Promise<InstallableKey | undefined> {
  const [key] = await db
    .select({ kid: issuerKeys.kid, status: issuerKeys.status, publicKey: issuerKeys.publicKey })
    .from(issuerKeys)
    .where(and(keysOf(scope), eq(issuerKeys.kid, kid)));
  return key;
}

function assertInstallable(
  claims: CertificateClaims,
  key: InstallableKey,
  at: { now: Date; isScheduled: boolean; current: CertificateRow | null },
) {
  if (key.status === "retired") {
    throw new AppError("key_retired", defineMessage("the issuer key {kid} is retired"), { kid: key.kid });
  }
  if (claims.sub !== key.kid || claims.cnf.jwk.pub !== key.publicKey) {
    throw invalidCertificate("otherKey");
  }
  if (fromNumericDate(claims.exp) <= at.now) {
    throw invalidCertificate("expired");
  }
  if (at.isScheduled && key.status !== "active") {
    throw invalidCertificate("notYetValid");
  }
  if (at.isScheduled && at.current && fromNumericDate(claims.nbf) > at.current.exp) {
    throw invalidCertificate("gap");
  }
}

async function signedByActiveRoot(candidates: readonly RootRow[], scope: TenantScope, token: string, now: Date) {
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
  throw invalidCertificate("unsigned");
}

export async function storeInstalledCertificate(
  deps: Deps,
  tx: Tx,
  actor: Actor,
  scope: TenantScope,
  input: { key: InstallableKey; token: string },
) {
  const { key, token } = input;
  const { kid } = key;
  const candidates = await activeRoots(tx, scope, await modeOf(tx, scope, "update"));
  if (candidates.length === 0) {
    throw rootRequired();
  }
  const now = deps.now();
  const { root, claims } = await signedByActiveRoot(candidates, scope, token, now);
  const isScheduled = fromNumericDate(claims.nbf) > now;
  const current = isScheduled ? await currentCertificate(tx, scope, kid) : null;
  assertInstallable(claims, key, { now, isScheduled, current });
  await deleteScheduled(tx, scope, kid);
  await storeCertificate(tx, scope, { kid, rootId: root.id, token, claims, scheduled: isScheduled, at: now });
  await recordInstalled(tx, actor, scope, { kid, claims, scheduled: isScheduled, at: now });
  if (!isScheduled && key.status === "pending") {
    await activateKey(deps, tx, actor, scope, kid);
  }
}

export async function installCertificate(deps: Deps, principal: Principal, kid: string, token: string) {
  await assertOwnerProof(deps, principal);
  const scope = keyScope(await keyOf(deps.db, principal, kid));
  await deps.db.transaction(async (tx) => {
    await writableModeOf(deps, tx, scope);
    await storeInstalledCertificate(deps, tx, actorOf(principal), scope, {
      key: await keyOf(tx, principal, kid),
      token,
    });
  });
  return issuerView(deps.db, scope, await keyOf(deps.db, principal, kid));
}

function certificateView(row: CertificateRow | null) {
  return row
    ? { id: row.id, rootId: row.rootId, nbf: row.nbf.toISOString(), exp: row.exp.toISOString(), certificate: row.token }
    : null;
}

export async function issuerView(db: Db, scope: TenantScope, key: KeyRow) {
  const [revoked] = await db
    .select({ revokedAt: revokedIssuers.revokedAt })
    .from(revokedIssuers)
    .where(and(revokedOf(scope), eq(revokedIssuers.kid, key.kid)));
  return {
    kid: key.kid,
    productId: key.productId,
    publicKey: key.publicKey,
    status: key.status,
    createdAt: key.createdAt.toISOString(),
    revokedAt: revoked?.revokedAt.toISOString() ?? null,
    current: certificateView(await currentCertificate(db, scope, key.kid)),
    next: certificateView(await scheduledCertificate(db, scope, key.kid)),
  };
}
