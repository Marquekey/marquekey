import { distributionIssuers } from "@marquekey/db/enterprise/distribution";
import { resellerIssuers } from "@marquekey/db/enterprise/resellers";
import { issuerKeys, roots } from "@marquekey/db/trust";
import { defineMessage } from "@marquekey/i18n";
import { fromNumericDate, numericDate, SECONDS } from "@marquekey/platform/time";
import { readDistributionCertificate } from "@marquekey/root-signing";
import { and, desc, eq, inArray } from "drizzle-orm";
import { recordForPrincipal } from "../../audit/audit.service.ts";
import { assertCapabilityEnabled } from "../../capabilities/capabilities.service.ts";
import { type Deps, type Principal, scopeOf, type TenantScope, type Tx } from "../../infra/context.ts";
import { AppError } from "../../infra/errors.ts";
import { ownedProduct } from "../../infra/products.ts";
import { readVendorSettings } from "../../infra/settings.ts";
import { assertOwnerProof } from "../../sessions/sessions.service.ts";
import { certifyDistributionOnServer } from "../../trust/trust.distribution.ts";
import { coSignDistribution } from "../../trust/trust.multiroot.ts";
import { publishAllRevocations, revokeKid } from "../../trust/trust.revocations.ts";
import {
  assertSigningActive,
  currentRoot,
  type Db,
  eventOf,
  issuerJwk,
  latestRevocation,
  modeOf,
  rootRequired,
  writableModeOf,
} from "../../trust/trust.service.ts";
import { isIssuerRevoked } from "../../trust/trust.sign.ts";

export type DistributionIssuerRow = typeof distributionIssuers.$inferSelect;

export function issuerView(
  row: Pick<
    DistributionIssuerRow,
    "kid" | "productId" | "mode" | "publicKey" | "custody" | "status" | "exp" | "createdAt"
  >,
) {
  return {
    kid: row.kid,
    productId: row.productId,
    mode: row.mode,
    publicKey: row.publicKey,
    custody: row.custody,
    status: row.status,
    exp: row.exp?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

function ofScope(scope: TenantScope) {
  return and(
    eq(distributionIssuers.vendorId, scope.vendorId),
    eq(distributionIssuers.productId, scope.productId),
    eq(distributionIssuers.mode, scope.mode),
  );
}

function issuerNotFound() {
  return new AppError("not_found", defineMessage("distribution issuer not found"));
}

function invalidCertificate() {
  return new AppError(
    "invalid_certificate",
    defineMessage("the certificate cannot be installed: it is not a distribution certificate of this product and mode"),
  );
}

export async function lifetimeOf(db: Db, vendorId: string) {
  const settings = await readVendorSettings(db, vendorId, [
    "distribution.certificateDays",
    "issuer.certificateGraceDays",
  ]);
  return {
    lifetimeSeconds: settings["distribution.certificateDays"] * SECONDS.day,
    graceSeconds: settings["issuer.certificateGraceDays"] * SECONDS.day,
  };
}

async function assertSubFree(tx: Tx, scope: TenantScope, kid: string) {
  const [vendorKey] = await tx
    .select({ kid: issuerKeys.kid })
    .from(issuerKeys)
    .where(
      and(eq(issuerKeys.vendorId, scope.vendorId), eq(issuerKeys.productId, scope.productId), eq(issuerKeys.kid, kid)),
    );
  const [resellerKey] = await tx
    .select({ kid: resellerIssuers.kid })
    .from(resellerIssuers)
    .where(
      and(
        eq(resellerIssuers.vendorId, scope.vendorId),
        eq(resellerIssuers.productId, scope.productId),
        eq(resellerIssuers.kid, kid),
      ),
    );
  const [known] = await tx
    .select({ kid: distributionIssuers.kid })
    .from(distributionIssuers)
    .where(and(ofScope(scope), eq(distributionIssuers.kid, kid)));
  if (vendorKey || resellerKey || known) {
    throw new AppError("issuer_sub_taken", defineMessage("the issuer id {kid} is already certified"), { kid });
  }
}

async function certifiedInRootApp(
  deps: Deps,
  tx: Tx,
  scope: TenantScope,
  modeRow: Awaited<ReturnType<typeof modeOf>>,
  token: string,
) {
  const root = await currentRoot(tx, scope, modeRow);
  if (root?.status !== "active") {
    throw rootRequired();
  }
  const claims = await readDistributionCertificate(token, {
    product: scope.productId,
    publicKey: root.publicKey,
  }).catch(() => {
    throw invalidCertificate();
  });
  if (claims.mdl < claims.exp - claims.iat || fromNumericDate(claims.exp) <= deps.now()) {
    throw invalidCertificate();
  }
  await assertSubFree(tx, scope, claims.sub);
  return {
    kid: claims.sub,
    publicKey: claims.cnf.jwk.pub,
    privateKeyEnc: null,
    custody: "root_app" as const,
    certificate: token,
    exp: fromNumericDate(claims.exp),
  };
}

export async function createDistributionIssuer(
  deps: Deps,
  principal: Principal,
  input: { productId: string; certificate?: string | undefined; kmsKeyId?: string | undefined },
) {
  await assertOwnerProof(deps, principal);
  if (input.kmsKeyId !== undefined) {
    await assertCapabilityEnabled(deps, "resellers.brands", principal.vendorId);
  }
  return deps.db.transaction(async (tx) => {
    await assertSigningActive(tx);
    await ownedProduct(tx, principal, input.productId);
    const scope = scopeOf({ vendorId: principal.vendorId, productId: input.productId, mode: principal.mode });
    const modeRow = await writableModeOf(deps, tx, scope);
    const isChain = modeRow.trustMode === "chain";
    if (isChain && input.certificate === undefined) {
      throw new AppError(
        "certificate_missing",
        defineMessage("this mode signs in the root app; create the issuer there and send its certificate"),
      );
    }
    if (!isChain && input.certificate !== undefined) {
      throw new AppError(
        "invalid_request",
        defineMessage("certificate: this mode signs on the server, so no certificate is sent"),
        {},
        { setting: "certificate" },
      );
    }
    if (isChain && input.kmsKeyId !== undefined) {
      throw new AppError("invalid_request", defineMessage("kmsKeyId: this mode signs in the root app"));
    }
    const issuer =
      input.certificate === undefined
        ? await certifyDistributionOnServer(deps, tx, scope, modeRow, {
            kmsKeyId: input.kmsKeyId,
            lifetime: await lifetimeOf(tx, scope.vendorId),
          })
        : await certifiedInRootApp(deps, tx, scope, modeRow, input.certificate);
    const now = deps.now();
    await tx
      .update(distributionIssuers)
      .set({ status: "retired" })
      .where(and(ofScope(scope), eq(distributionIssuers.status, "active")));
    const [row] = await tx
      .insert(distributionIssuers)
      .values({ ...scope, ...issuer, status: "active", createdAt: now })
      .returning();
    if (!isChain) {
      await coSignDistribution(deps, tx, scope, modeRow, { kid: issuer.kid, token: issuer.certificate });
    }
    await recordForPrincipal(tx, principal, {
      action: "distribution.issuer_created",
      ...eventOf(scope, now),
      data: { kid: issuer.kid, custody: issuer.custody, exp: numericDate(issuer.exp) },
    });
    return issuerView(row as DistributionIssuerRow);
  });
}

export async function listDistributionIssuers(deps: Deps, principal: Principal, productId: string) {
  await ownedProduct(deps.db, principal, productId);
  const rows = await deps.db
    .select({
      kid: distributionIssuers.kid,
      productId: distributionIssuers.productId,
      mode: distributionIssuers.mode,
      publicKey: distributionIssuers.publicKey,
      custody: distributionIssuers.custody,
      status: distributionIssuers.status,
      exp: distributionIssuers.exp,
      createdAt: distributionIssuers.createdAt,
    })
    .from(distributionIssuers)
    .where(ofScope(scopeOf({ vendorId: principal.vendorId, productId, mode: principal.mode })))
    .orderBy(desc(distributionIssuers.createdAt), desc(distributionIssuers.kid));
  return { data: rows.map(issuerView) };
}

async function rootOfCertificate(db: Db, scope: TenantScope, token: string) {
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
    const claims = await readDistributionCertificate(token, {
      product: scope.productId,
      publicKey: root.publicKey,
    }).catch(() => null);
    if (claims) {
      return root.id;
    }
  }
  return null;
}

async function ownedIssuer(tx: Tx, principal: Principal, kid: string) {
  const ids = principal.productIds;
  const [row] = await tx
    .select()
    .from(distributionIssuers)
    .where(
      and(
        eq(distributionIssuers.vendorId, principal.vendorId),
        eq(distributionIssuers.mode, principal.mode),
        eq(distributionIssuers.kid, kid),
        ids ? inArray(distributionIssuers.productId, [...ids]) : undefined,
      ),
    )
    .for("update");
  if (!row) {
    throw issuerNotFound();
  }
  return row;
}

async function revokeDistributionKid(deps: Deps, tx: Tx, scope: TenantScope, row: DistributionIssuerRow) {
  if (row.certificate === null) {
    throw new AppError("certificate_missing", defineMessage("this distribution issuer has no certificate to revoke"));
  }
  const modeRow = await modeOf(tx, scope, "update");
  const certifiedBy = await rootOfCertificate(tx, scope, row.certificate);
  const rootId = certifiedBy ?? modeRow.rootId;
  if (!rootId) {
    throw rootRequired();
  }
  const isNew = await revokeKid(tx, scope, { rootId, kid: row.kid, at: deps.now() });
  if (modeRow.trustMode !== "simple") {
    return null;
  }
  if (!isNew) {
    return (await latestRevocation(tx, scope, rootId))?.seq ?? null;
  }
  return publishAllRevocations(deps, tx, scope, modeRow, rootId);
}

export async function revokeDistributionIssuer(deps: Deps, principal: Principal, kid: string) {
  await assertOwnerProof(deps, principal);
  return deps.db.transaction(async (tx) => {
    const row = await ownedIssuer(tx, principal, kid);
    const scope = scopeOf(row);
    const seq = await revokeDistributionKid(deps, tx, scope, row);
    await recordForPrincipal(tx, principal, {
      action: "distribution.issuer_revoked",
      ...eventOf(scope, deps.now()),
      data: { kid, seq },
    });
    return { ...issuerView({ ...row, status: "revoked" }), revocationSeq: seq };
  });
}

function issuerMissing() {
  return new AppError(
    "distribution_issuer_missing",
    defineMessage("this product and mode have no active distribution issuer"),
  );
}

export async function activeDistributionIssuer(db: Db, deps: Pick<Deps, "now">, scope: TenantScope) {
  const [row] = await db
    .select()
    .from(distributionIssuers)
    .where(and(ofScope(scope), eq(distributionIssuers.status, "active")))
    .orderBy(desc(distributionIssuers.createdAt), desc(distributionIssuers.kid))
    .limit(1);
  if (!row?.certificate || !row.exp || row.exp <= deps.now() || (await isIssuerRevoked(db, scope, row.kid))) {
    throw issuerMissing();
  }
  return { row, certificate: row.certificate, exp: row.exp };
}

export function distributionIssuerJwk(row: DistributionIssuerRow) {
  return issuerJwk(row);
}

export async function issuerOfKid(db: Db, scope: TenantScope, kid: string) {
  const [row] = await db
    .select()
    .from(distributionIssuers)
    .where(and(ofScope(scope), eq(distributionIssuers.kid, kid)));
  if (!row) {
    throw issuerNotFound();
  }
  return row;
}
