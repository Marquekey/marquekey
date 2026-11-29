import { resellerIssuers } from "@marquekey/db/enterprise/resellers";
import { licenses } from "@marquekey/db/licenses";
import { products } from "@marquekey/db/products";
import { resellers } from "@marquekey/db/resellers";
import { testOrLive } from "@marquekey/platform/modes";
import { addDays, numericDate, SECONDS, secondsSince } from "@marquekey/platform/time";
import { and, count, eq, gt, isNotNull, ne, or } from "drizzle-orm";
import { hasEvent, recordEvent } from "../../audit/audit.service.ts";
import { type Deps, scopeOf, type TenantScope, type Tx } from "../../infra/context.ts";
import { AppError } from "../../infra/errors.ts";
import { readVendorSettings } from "../../infra/settings.ts";
import { isSigningPaused } from "../../instance-backups/instance-backups.restore.ts";
import { emitNotice } from "../../notifications/notifications.service.ts";
import { planWithEntitlements } from "../../plans/plans.service.ts";
import { certifyResellerKey, reissueServerCertificate, resellerIssuerKey } from "../../trust/trust.resellers.ts";
import { assertSigningActive, modeOf } from "../../trust/trust.service.ts";
import { ceilingOfPlan } from "./resellers.ceiling.ts";
import { resellerPolicy } from "./resellers.issuers.ts";
import type { ResellerRow } from "./resellers.service.ts";

const SYSTEM = { type: "system" } as const;

export async function checkResellerCertificates(deps: Deps) {
  const rows = await deps.db
    .select({
      vendorId: resellerIssuers.vendorId,
      productId: resellerIssuers.productId,
      mode: resellerIssuers.mode,
      resellerId: resellerIssuers.resellerId,
      kid: resellerIssuers.kid,
    })
    .from(resellerIssuers)
    .innerJoin(
      resellers,
      and(eq(resellers.vendorId, resellerIssuers.vendorId), eq(resellers.id, resellerIssuers.resellerId)),
    )
    .where(and(eq(resellerIssuers.status, "active"), isNotNull(resellerIssuers.certificate)));
  for (const row of rows) {
    try {
      await checkResellerIssuer(deps, scopeOf(row), row.resellerId, row.kid);
    } catch (error) {
      deps.log("resellers.certificate_check_failed", {
        vendorId: row.vendorId,
        productId: row.productId,
        mode: row.mode,
        resellerId: row.resellerId,
        error: error instanceof AppError ? error.code : String(error),
      });
    }
  }
}

async function followPlanCeiling(tx: Tx, reseller: ResellerRow): Promise<ResellerRow> {
  if (reseller.planId === null) {
    return reseller;
  }
  const plan = await planWithEntitlements(tx, reseller, reseller.planId);
  if (!plan) {
    return reseller;
  }
  const ceiling = { ...ceilingOfPlan(plan.plan, plan.entitlements) };
  await tx
    .update(resellers)
    .set({ ceiling })
    .where(and(eq(resellers.vendorId, reseller.vendorId), eq(resellers.id, reseller.id)));
  return { ...reseller, ceiling };
}

async function licensesToKeep(tx: Tx, reseller: ResellerRow, now: Date): Promise<number> {
  const [row] = await tx
    .select({ total: count() })
    .from(licenses)
    .where(
      and(
        eq(licenses.vendorId, reseller.vendorId),
        eq(licenses.productId, reseller.productId),
        eq(licenses.mode, reseller.mode),
        eq(licenses.resellerId, reseller.id),
        ne(licenses.status, "revoked"),
        or(eq(licenses.term, "perpetual"), gt(licenses.contractEndsAt, now)),
      ),
    );
  return row?.total ?? 0;
}

type IssuerRow = typeof resellerIssuers.$inferSelect;

async function warnExpiring(
  tx: Tx,
  scope: TenantScope,
  input: {
    reseller: ResellerRow;
    issuer: IssuerRow & { exp: Date };
    step: "sign_in_root_app" | "review_restore";
    criticalDays: number;
    now: Date;
  },
) {
  const { reseller, issuer, now } = input;
  const [product] = await tx
    .select({ name: products.name })
    .from(products)
    .where(and(eq(products.vendorId, scope.vendorId), eq(products.id, scope.productId)));
  const productName = product?.name ?? scope.productId;
  const daysLeft = Math.max(0, Math.ceil(secondsSince(now, issuer.exp) / SECONDS.day));
  const severity: "critical" | "warning" = daysLeft <= input.criticalDays ? "critical" : "warning";
  const data = {
    kind: "reseller" as const,
    productName,
    daysLeft,
    expiresAt: issuer.exp.toISOString(),
    resellerName: reseller.name,
    licensesAtRisk: await licensesToKeep(tx, reseller, now),
  };
  const dedupeKey = `reseller:${issuer.kid}:${numericDate(issuer.exp)}:${severity}`;
  const notice = {
    type: "certificate.expiring" as const,
    vendorId: scope.vendorId,
    mode: testOrLive(scope.mode),
    subject: { type: "product", ref: scope.productId, name: productName },
    severity,
    at: now,
  };
  await emitNotice(tx, {
    ...notice,
    resellerId: null,
    dedupeKey: `${dedupeKey}:vendor`,
    data: { ...data, nextStep: input.step },
  });
  if (reseller.topology === "tenant") {
    await emitNotice(tx, {
      ...notice,
      resellerId: reseller.id,
      dedupeKey: `${dedupeKey}:reseller`,
      data: { ...data, nextStep: "ask_vendor" },
    });
  }
}

export async function checkResellerIssuer(
  deps: Deps,
  scope: TenantScope,
  resellerId: string,
  kid: string,
  options: { isDue?: boolean } = {},
) {
  const settings = await readVendorSettings(deps.db, scope.vendorId, [
    "resellers.certificateWarnDays",
    "issuer.certificateCriticalDays",
  ]);
  await deps.db.transaction(async (tx) => {
    const [reseller] = await tx
      .select()
      .from(resellers)
      .where(and(eq(resellers.vendorId, scope.vendorId), eq(resellers.id, resellerId)))
      .for("update");
    const [issuer] = await tx
      .select()
      .from(resellerIssuers)
      .where(
        and(
          eq(resellerIssuers.vendorId, scope.vendorId),
          eq(resellerIssuers.productId, scope.productId),
          eq(resellerIssuers.mode, scope.mode),
          eq(resellerIssuers.kid, kid),
        ),
      );
    const now = deps.now();
    if (
      !reseller ||
      issuer?.status !== "active" ||
      !issuer.exp ||
      (issuer.exp > addDays(now, settings["resellers.certificateWarnDays"]) && !options.isDue)
    ) {
      return;
    }
    const isServer = reseller.topology === "server";
    if (isServer && (reseller.status === "ended" || reseller.status === "suspended")) {
      return;
    }
    if (reseller.status === "ended" && (await licensesToKeep(tx, reseller, now)) === 0) {
      return;
    }
    const event = {
      vendorId: scope.vendorId,
      productId: scope.productId,
      mode: scope.mode,
      resellerId,
      at: now,
    };
    const modeRow = await modeOf(tx, scope, "update");
    const current = await followPlanCeiling(tx, reseller);
    if (modeRow.trustMode === "simple" && (options.isDue || !(await isSigningPaused(tx)))) {
      await assertSigningActive(tx);
      const policy = await resellerPolicy(tx, current);
      const signed = isServer
        ? await reissueServerCertificate(deps, tx, scope, { row: issuer, policy })
        : await certifyResellerKey(deps, tx, scope, {
            resellerId,
            key: await resellerIssuerKey(deps, tx, scope, issuer),
            policy,
          });
      await recordEvent(tx, SYSTEM, {
        action: "reseller.certificate_renewed",
        ...event,
        data: { resellerId, kid, exp: signed.claims.exp, previousExp: numericDate(issuer.exp) },
      });
      return;
    }
    if (issuer.exp > addDays(now, settings["resellers.certificateWarnDays"])) {
      return;
    }
    await warnExpiring(tx, scope, {
      reseller: current,
      issuer: { ...issuer, exp: issuer.exp },
      step: modeRow.trustMode === "simple" ? "review_restore" : "sign_in_root_app",
      criticalDays: settings["issuer.certificateCriticalDays"],
      now,
    });
    const exp = numericDate(issuer.exp);
    const warned = await hasEvent(tx, {
      vendorId: scope.vendorId,
      action: "reseller.certificate_expiring",
      data: { kid, exp },
    });
    if (!warned) {
      await recordEvent(tx, SYSTEM, {
        action: "reseller.certificate_expiring",
        ...event,
        data: { resellerId, kid, exp },
      });
    }
  });
}
