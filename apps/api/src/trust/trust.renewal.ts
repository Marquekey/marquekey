import { productModes, products } from "@marquekey/db/products";
import { issuerCertificates, issuerKeys } from "@marquekey/db/trust";
import { testOrLive } from "@marquekey/platform/modes";
import { addDays, addSeconds, numericDate, SECONDS, secondsSince } from "@marquekey/platform/time";
import { and, eq, gt, isNotNull, sql } from "drizzle-orm";
import { recordEvent } from "../audit/audit.service.ts";
import { KmsUnavailable, recordKmsJobFailure } from "../enterprise/kms/kms.signer.ts";
import { type Deps, scopeOf, type TenantScope, type Tx } from "../infra/context.ts";
import { AppError } from "../infra/errors.ts";
import { readVendorSettings, vendorSetting } from "../infra/settings.ts";
import { isSigningPaused } from "../instance-backups/instance-backups.restore.ts";
import { emitNotice } from "../notifications/notifications.service.ts";
import {
  currentCertificate,
  promoteScheduled,
  recordInstalled,
  renewForRoot,
  scheduledCertificate,
  signForKey,
} from "./trust.certificates.ts";
import { otherServingRoots, renewPartnerSides, vendorCertificates } from "./trust.multiroot.ts";
import {
  assertSigningActive,
  type CertificateRow,
  certificatesOf,
  type Db,
  eventOf,
  issuerJwk,
  issuerSigningKey,
  keysOf,
  type ModeRow,
  modeOf,
  openRoot,
} from "./trust.service.ts";
import type { ActiveSigner } from "./trust.sign.ts";

const SYSTEM = { type: "system" } as const;

export async function renewDueCertificates(deps: Deps) {
  const rows = await deps.db
    .select({ vendorId: productModes.vendorId, productId: productModes.productId, mode: productModes.mode })
    .from(productModes)
    .where(isNotNull(productModes.activeIssuerKid));
  for (const row of rows) {
    try {
      await checkCertificate(deps, scopeOf(row));
    } catch (error) {
      deps.log("issuer.certificate_check_failed", {
        vendorId: row.vendorId,
        productId: row.productId,
        mode: row.mode,
        error: error instanceof AppError ? error.code : String(error),
      });
    }
  }
}

async function renewInServer(deps: Deps, tx: Tx, scope: TenantScope, mode: ModeRow, kid: string) {
  const [key] = await tx
    .select()
    .from(issuerKeys)
    .where(and(keysOf(scope), eq(issuerKeys.kid, kid)));
  if (!key) {
    return;
  }
  const root = await openRoot(deps, tx, scope, mode);
  const signingKey = await issuerSigningKey(deps, tx, scope, key);
  const signed = await signForKey(deps, tx, scope, root, { kid, jwk: issuerJwk(key), signingKey });
  await recordInstalled(tx, SYSTEM, scope, { kid, claims: signed.claims, scheduled: false, at: deps.now() });
}

async function warnExpiring(
  tx: Tx,
  scope: TenantScope,
  input: { kid: string; certificate: CertificateRow; criticalDays: number; now: Date },
) {
  const { kid, certificate, now } = input;
  const [product] = await tx
    .select({ name: products.name })
    .from(products)
    .where(and(eq(products.vendorId, scope.vendorId), eq(products.id, scope.productId)));
  const name = product?.name ?? scope.productId;
  const daysLeft = Math.max(0, Math.ceil(secondsSince(now, certificate.exp) / SECONDS.day));
  const severity = daysLeft <= input.criticalDays ? "critical" : "warning";
  const noticeId = await emitNotice(tx, {
    type: "certificate.expiring",
    vendorId: scope.vendorId,
    resellerId: null,
    mode: testOrLive(scope.mode),
    subject: { type: "product", ref: scope.productId, name },
    severity,
    dedupeKey: `issuer:${kid}:${certificate.id}:${severity}`,
    data: { kind: "issuer", productName: name, daysLeft, expiresAt: certificate.exp.toISOString() },
    at: now,
  });
  if (noticeId) {
    await recordEvent(tx, SYSTEM, {
      action: "issuer.certificate_expiring",
      ...eventOf(scope, now),
      data: { kid, exp: numericDate(certificate.exp), daysLeft },
    });
  }
}

interface RenewalWindow {
  warnFrom: Date;
  criticalDays: number;
  now: Date;
}

async function settled(work: Promise<void>): Promise<{ error: unknown } | null> {
  try {
    await work;
    return null;
  } catch (error) {
    return { error };
  }
}

async function renewCurrentRoot(
  deps: Deps,
  tx: Tx,
  scope: TenantScope,
  mode: ModeRow,
  input: { kid: string; certificate: CertificateRow; window: RenewalWindow },
) {
  const { kid, certificate, window } = input;
  const warning = { kid, certificate, criticalDays: window.criticalDays, now: window.now };
  if (mode.trustMode !== "simple") {
    await warnExpiring(tx, scope, warning);
    return;
  }
  await assertSigningActive(tx);
  const failure = await settled(tx.transaction((savepoint) => renewInServer(deps, savepoint, scope, mode, kid)));
  if (!failure) {
    return;
  }
  if (!(failure.error instanceof KmsUnavailable)) {
    throw failure.error;
  }
  await recordKmsJobFailure(deps, tx, failure.error.key, failure.error.failure);
  await warnExpiring(tx, scope, warning);
}

async function recordRootFailure(deps: Deps, tx: Tx, scope: TenantScope, rootId: string, error: unknown) {
  if (error instanceof KmsUnavailable) {
    await recordKmsJobFailure(deps, tx, error.key, error.failure);
    return;
  }
  deps.log("issuer.root_renewal_failed", {
    vendorId: scope.vendorId,
    productId: scope.productId,
    mode: scope.mode,
    rootId,
    error: error instanceof AppError ? error.code : String(error),
  });
}

async function renewOtherRoots(deps: Deps, tx: Tx, scope: TenantScope, mode: ModeRow, window: RenewalWindow) {
  const kid = mode.activeIssuerKid;
  for (const root of await otherServingRoots(deps, tx, scope, mode)) {
    const [certificate] = kid
      ? (await vendorCertificates(tx, scope, kid)).filter((row) => row.rootId === root.row.id)
      : [];
    const due = kid && certificate && certificate.exp <= window.warnFrom ? { kid, certificate } : null;
    const failure = await settled(
      tx.transaction(async (savepoint) => {
        if (due) {
          await renewForRoot(deps, savepoint, scope, root, { kid: due.kid, token: due.certificate.token });
        }
        await renewPartnerSides(deps, savepoint, scope, root, window.warnFrom);
      }),
    );
    if (!failure) {
      continue;
    }
    await recordRootFailure(deps, tx, scope, root.row.id, failure.error);
    if (due) {
      await warnExpiring(tx, scope, { ...due, criticalDays: window.criticalDays, now: window.now });
    }
  }
}

export async function checkCertificate(deps: Deps, scope: TenantScope) {
  const settings = await readVendorSettings(deps.db, scope.vendorId, [
    "issuer.certificateWarnDays",
    "issuer.certificateCriticalDays",
  ]);
  const now = deps.now();
  const window = {
    warnFrom: addDays(now, settings["issuer.certificateWarnDays"]),
    criticalDays: settings["issuer.certificateCriticalDays"],
    now,
  };
  const current = await settled(
    deps.db.transaction(async (tx) => {
      const mode = await modeOf(tx, scope, "update");
      const kid = mode.activeIssuerKid;
      if (!kid) {
        return;
      }
      await promoteScheduled(deps, tx, scope, kid);
      const certificate = await currentCertificate(tx, scope, kid);
      const isDue = certificate && certificate.exp <= window.warnFrom && !(await scheduledCertificate(tx, scope, kid));
      if (certificate && isDue) {
        await renewCurrentRoot(deps, tx, scope, mode, { kid, certificate, window });
      }
    }),
  );
  await deps.db.transaction(async (tx) => {
    const mode = await modeOf(tx, scope, "update");
    if (mode.activeIssuerKid && mode.trustMode === "simple" && !(await isSigningPaused(tx))) {
      await renewOtherRoots(deps, tx, scope, mode, window);
    }
  });
  if (current) {
    throw current.error;
  }
}

export async function certificateReachOf(db: Db, scope: TenantScope, at: Date): Promise<number | null> {
  const mode = await modeOf(db, scope, "none");
  if (mode.trustMode !== "simple") {
    return null;
  }
  return numericDate(at) + (await vendorSetting(db, scope.vendorId, "issuer.certificateDays")) * SECONDS.day;
}

async function isRenewedToday(tx: Tx, scope: TenantScope, kid: string, now: Date) {
  const [recent] = await tx
    .select({ id: issuerCertificates.id })
    .from(issuerCertificates)
    .where(and(certificatesOf(scope, kid), gt(issuerCertificates.createdAt, addSeconds(now, -SECONDS.day))))
    .limit(1);
  return recent !== undefined;
}

export async function renewAhead(deps: Deps, tx: Tx, signer: ActiveSigner, wantedExp: number): Promise<boolean> {
  const { scope, kid, resellerId } = signer;
  if (resellerId !== null) {
    return false;
  }
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`issuer-renewal:${scope.vendorId}:${scope.productId}:${scope.mode}:${kid}`}, 0))`,
  );
  const certificate = await currentCertificate(tx, scope, kid);
  if (!certificate) {
    return false;
  }
  if (numericDate(certificate.exp) >= wantedExp) {
    return true;
  }
  const now = deps.now();
  const reach = await certificateReachOf(tx, scope, now);
  if (reach !== null && reach >= wantedExp && !(await isRenewedToday(tx, scope, kid, now))) {
    await renewInServer(deps, tx, scope, await modeOf(tx, scope, "none"), kid);
    return true;
  }
  const criticalDays = await vendorSetting(tx, scope.vendorId, "issuer.certificateCriticalDays");
  await warnExpiring(tx, scope, { kid, certificate, criticalDays, now });
  return false;
}
