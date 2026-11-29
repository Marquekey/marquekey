import { resellerIssuers } from "@marquekey/db/enterprise/resellers";
import { defineMessage } from "@marquekey/i18n";
import { SECONDS } from "@marquekey/platform/time";
import { UNLIMITED_ACTIVATIONS } from "@marquekey/root-signing";
import { and, desc, eq, inArray } from "drizzle-orm";
import { principalActor, recordEvent, recordForPrincipal } from "../../audit/audit.service.ts";
import { assertCapabilityEnabled } from "../../capabilities/capabilities.service.ts";
import { type Actor, type Deps, type Principal, scopeOf, type TenantScope, type Tx } from "../../infra/context.ts";
import { AppError } from "../../infra/errors.ts";
import { readVendorSettings } from "../../infra/settings.ts";
import { assertOwnerProof } from "../../sessions/sessions.service.ts";
import {
  certifyResellerKey,
  createResellerIssuerKey,
  installResellerCertificate,
  type ResellerIssuerView,
  type ResellerPolicy,
  resellerIssuerOf,
  resellerIssuerRequest,
  revocationReachOf,
  revokeResellerKid,
} from "../../trust/trust.resellers.ts";
import { modeOf } from "../../trust/trust.service.ts";
import { claimKmsKey, type KmsKeyRow } from "../kms/kms.signer.ts";
import { ceilingOf, markResellerCertified, ownedReseller, type ResellerRow } from "./resellers.service.ts";

export async function issuerStatesOf(db: Deps["db"], rows: readonly ResellerRow[]) {
  const [first] = rows;
  if (!first) {
    return [];
  }
  return db
    .select({
      resellerId: resellerIssuers.resellerId,
      kid: resellerIssuers.kid,
      status: resellerIssuers.status,
      exp: resellerIssuers.exp,
      certificate: resellerIssuers.certificate,
      createdAt: resellerIssuers.createdAt,
    })
    .from(resellerIssuers)
    .where(
      and(
        eq(resellerIssuers.vendorId, first.vendorId),
        inArray(resellerIssuers.productId, [...new Set(rows.map((row) => row.productId))]),
        eq(resellerIssuers.mode, first.mode),
        inArray(
          resellerIssuers.resellerId,
          rows.map((row) => row.id),
        ),
      ),
    )
    .orderBy(desc(resellerIssuers.createdAt));
}

export async function resellerPolicy(db: Deps["db"], row: ResellerRow): Promise<ResellerPolicy> {
  const ceiling = ceilingOf(row);
  const settings = await readVendorSettings(db, row.vendorId, ["issuer.maxDocumentDays"]);
  return {
    features: ceiling.features,
    limits: ceiling.limits,
    mdl: ceiling.mdl ?? settings["issuer.maxDocumentDays"] * SECONDS.day,
    mac: ceiling.mac ?? UNLIMITED_ACTIVATIONS,
  };
}

export function issuerView(row: ResellerIssuerView) {
  return {
    kid: row.kid,
    resellerId: row.resellerId,
    publicKey: row.publicKey,
    status: row.status,
    cap: row.cap,
    nbf: row.nbf?.toISOString() ?? null,
    exp: row.exp?.toISOString() ?? null,
    certificate: row.certificate,
    createdAt: row.createdAt.toISOString(),
  };
}

function assertTenant(row: ResellerRow) {
  if (row.topology !== "tenant") {
    throw new AppError(
      "invalid_request",
      defineMessage("a reseller with its own server signs with its own key; upload the request of its server"),
    );
  }
}

export function assertNotEnded(row: ResellerRow) {
  if (row.status === "ended") {
    throw new AppError("reseller_inactive", defineMessage("the reseller is {status}; it issues no new licenses"), {
      status: row.status,
    });
  }
}

export function assertServerCertifiable(row: ResellerRow) {
  if (row.status === "suspended" || row.status === "ended") {
    throw new AppError(
      "reseller_inactive",
      defineMessage("the reseller is {status}; it gets no new certificate until it is resumed"),
      { status: row.status },
    );
  }
}

export async function issuerOf(tx: Tx | Deps["db"], scope: TenantScope, resellerId: string, kid: string) {
  const row = await resellerIssuerOf(tx, scope, { resellerId, kid });
  if (!row) {
    throw new AppError("not_found", defineMessage("issuer key not found"));
  }
  return row;
}

export async function recordInstalled(
  tx: Tx,
  actor: Actor,
  reseller: ResellerRow,
  input: { kid: string; exp: number },
  at: Date,
) {
  await recordEvent(tx, actor, {
    action: "reseller.issuer_installed",
    vendorId: reseller.vendorId,
    productId: reseller.productId,
    mode: reseller.mode,
    resellerId: reseller.id,
    at,
    data: { resellerId: reseller.id, kid: input.kid, exp: input.exp },
  });
}

export async function certifyNewIssuer(
  deps: Deps,
  tx: Tx,
  actor: Actor,
  reseller: ResellerRow,
  kmsKey: KmsKeyRow | null,
) {
  const scope = scopeOf(reseller);
  const key = await createResellerIssuerKey(deps, tx, scope, reseller.id, kmsKey);
  const signed = await certifyResellerKey(deps, tx, scope, {
    resellerId: reseller.id,
    key,
    policy: await resellerPolicy(tx, reseller),
  });
  await markResellerCertified(tx, reseller);
  await recordInstalled(tx, actor, reseller, { kid: key.kid, exp: signed.claims.exp }, deps.now());
  return key.kid;
}

export async function createResellerIssuer(deps: Deps, principal: Principal, id: string, kmsKeyId?: string) {
  await assertOwnerProof(deps, principal);
  if (kmsKeyId !== undefined) {
    await assertCapabilityEnabled(deps, "resellers.issuers", principal.vendorId);
  }
  const { kid, request, scope } = await deps.db.transaction(async (tx) => {
    const reseller = await ownedReseller(tx, principal, id, "update");
    assertTenant(reseller);
    assertNotEnded(reseller);
    const scope = scopeOf(reseller);
    const modeRow = await modeOf(tx, scope, "update");
    const kmsKey = kmsKeyId
      ? await claimKmsKey(deps, tx, { vendorId: scope.vendorId, id: kmsKeyId, purpose: "issuer" })
      : null;
    if (modeRow.trustMode === "simple") {
      return {
        kid: await certifyNewIssuer(deps, tx, principalActor(principal), reseller, kmsKey),
        request: null,
        scope,
      };
    }
    const key = await createResellerIssuerKey(deps, tx, scope, reseller.id, kmsKey);
    return {
      kid: key.kid,
      request: await resellerIssuerRequest(deps, scope, key, await resellerPolicy(tx, reseller)),
      scope,
    };
  });
  return { issuer: issuerView(await issuerOf(deps.db, scope, id, kid)), request };
}

export async function installResellerIssuerCertificate(
  deps: Deps,
  principal: Principal,
  id: string,
  kid: string,
  token: string,
) {
  await assertOwnerProof(deps, principal);
  const current = await ownedReseller(deps.db, principal, id);
  const known = await issuerOf(deps.db, scopeOf(current), current.id, kid);
  if (known.certificate === null) {
    await assertCapabilityEnabled(deps, "resellers.issuers", principal.vendorId);
  }
  return deps.db.transaction(async (tx) => {
    const reseller = await ownedReseller(tx, principal, id, "update");
    if (reseller.topology === "server") {
      assertServerCertifiable(reseller);
    }
    const scope = scopeOf(reseller);
    const row = await issuerOf(tx, scope, reseller.id, kid);
    const claims = await installResellerCertificate(deps, tx, scope, { row, token });
    await markResellerCertified(tx, reseller);
    await recordInstalled(tx, principalActor(principal), reseller, { kid, exp: claims.exp }, deps.now());
    return issuerView(await issuerOf(tx, scope, reseller.id, kid));
  });
}

export async function revokeResellerIssuer(deps: Deps, principal: Principal, id: string, kid: string) {
  await assertOwnerProof(deps, principal);
  return deps.db.transaction(async (tx) => {
    const reseller = await ownedReseller(tx, principal, id, "update");
    const scope = scopeOf(reseller);
    const row = await issuerOf(tx, scope, reseller.id, kid);
    if (row.status === "pending") {
      throw new AppError(
        "certificate_missing",
        defineMessage("the issuer {kid} has no certificate yet, so there is nothing to revoke"),
        { kid },
      );
    }
    const modeRow = await modeOf(tx, scope, "update");
    const isTenant = reseller.topology === "tenant";
    if (row.status === "active" && isTenant && modeRow.trustMode === "chain") {
      throw new AppError(
        "certificate_missing",
        defineMessage("install the certificate of a new issuer before revoking {kid}, the active one"),
        { kid },
      );
    }
    const replacedBy =
      row.status === "active" && isTenant
        ? await certifyNewIssuer(deps, tx, principalActor(principal), reseller, null)
        : null;
    const { seq } = await revokeResellerKid(deps, tx, scope, row);
    await recordForPrincipal(tx, principal, {
      action: "reseller.issuer_revoked",
      vendorId: reseller.vendorId,
      productId: reseller.productId,
      mode: reseller.mode,
      resellerId: reseller.id,
      at: deps.now(),
      data: { resellerId: reseller.id, kid, replacedBy, seq },
    });
    const [active] = await tx
      .select({ kid: resellerIssuers.kid })
      .from(resellerIssuers)
      .where(and(eq(resellerIssuers.resellerId, reseller.id), eq(resellerIssuers.status, "active")))
      .limit(1);
    const reachUntil = isTenant ? null : (revocationReachOf(row)?.toISOString() ?? null);
    return { revokedKid: kid, activeKid: active?.kid ?? null, seq, reachUntil };
  });
}
