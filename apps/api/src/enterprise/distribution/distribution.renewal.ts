import { distributionIssuers } from "@marquekey/db/enterprise/distribution";
import { products } from "@marquekey/db/products";
import { testOrLive } from "@marquekey/platform/modes";
import { addDays, fromNumericDate, numericDate, SECONDS, secondsSince } from "@marquekey/platform/time";
import { and, eq, isNotNull } from "drizzle-orm";
import { recordEvent } from "../../audit/audit.service.ts";
import { type Deps, scopeOf, type TenantScope } from "../../infra/context.ts";
import { AppError } from "../../infra/errors.ts";
import { readVendorSettings } from "../../infra/settings.ts";
import { isSigningPaused } from "../../instance-backups/instance-backups.restore.ts";
import { emitNotice } from "../../notifications/notifications.service.ts";
import { reissueDistributionCertificate } from "../../trust/trust.distribution.ts";
import { coSignDistribution } from "../../trust/trust.multiroot.ts";
import { eventOf, modeOf } from "../../trust/trust.service.ts";
import { lifetimeOf } from "./distribution.issuers.ts";

const SYSTEM = { type: "system" } as const;

export async function checkDistributionCertificates(deps: Deps): Promise<number> {
  const rows = await deps.db
    .select({
      vendorId: distributionIssuers.vendorId,
      productId: distributionIssuers.productId,
      mode: distributionIssuers.mode,
      kid: distributionIssuers.kid,
    })
    .from(distributionIssuers)
    .where(and(eq(distributionIssuers.status, "active"), isNotNull(distributionIssuers.certificate)));
  let renewed = 0;
  for (const row of rows) {
    try {
      renewed += (await checkDistributionIssuer(deps, scopeOf(row), row.kid)) ? 1 : 0;
    } catch (error) {
      deps.log("distribution.certificate_check_failed", {
        vendorId: row.vendorId,
        productId: row.productId,
        mode: row.mode,
        kid: row.kid,
        error: error instanceof AppError ? error.code : String(error),
      });
    }
  }
  return renewed;
}

async function checkDistributionIssuer(deps: Deps, scope: TenantScope, kid: string): Promise<boolean> {
  const settings = await readVendorSettings(deps.db, scope.vendorId, [
    "issuer.certificateWarnDays",
    "issuer.certificateCriticalDays",
  ]);
  return deps.db.transaction(async (tx) => {
    const [row] = await tx
      .select()
      .from(distributionIssuers)
      .where(
        and(
          eq(distributionIssuers.vendorId, scope.vendorId),
          eq(distributionIssuers.productId, scope.productId),
          eq(distributionIssuers.mode, scope.mode),
          eq(distributionIssuers.kid, kid),
        ),
      )
      .for("update");
    const now = deps.now();
    const warnFrom = addDays(now, settings["issuer.certificateWarnDays"]);
    if (row?.status !== "active" || !row.certificate || !row.exp || row.exp > warnFrom) {
      return false;
    }
    const modeRow = await modeOf(tx, scope, "update");
    if (modeRow.trustMode === "simple" && !(await isSigningPaused(tx))) {
      const signed = await reissueDistributionCertificate(deps, tx, scope, modeRow, {
        row,
        lifetime: await lifetimeOf(tx, scope.vendorId),
      });
      const exp = fromNumericDate(signed.claims.exp);
      await tx
        .update(distributionIssuers)
        .set({ certificate: signed.token, exp })
        .where(
          and(
            eq(distributionIssuers.vendorId, scope.vendorId),
            eq(distributionIssuers.productId, scope.productId),
            eq(distributionIssuers.mode, scope.mode),
            eq(distributionIssuers.kid, kid),
          ),
        );
      await coSignDistribution(deps, tx, scope, modeRow, { kid, token: signed.token });
      await recordEvent(tx, SYSTEM, {
        action: "distribution.issuer_renewed",
        ...eventOf(scope, now),
        data: { kid, exp: signed.claims.exp, previousExp: numericDate(row.exp) },
      });
      return true;
    }
    const [product] = await tx
      .select({ name: products.name })
      .from(products)
      .where(and(eq(products.vendorId, scope.vendorId), eq(products.id, scope.productId)));
    const name = product?.name ?? scope.productId;
    const daysLeft = Math.max(0, Math.ceil(secondsSince(now, row.exp) / SECONDS.day));
    const severity = daysLeft <= settings["issuer.certificateCriticalDays"] ? "critical" : "warning";
    await emitNotice(tx, {
      type: "certificate.expiring",
      vendorId: scope.vendorId,
      resellerId: null,
      mode: testOrLive(scope.mode),
      subject: { type: "product", ref: scope.productId, name },
      severity,
      dedupeKey: `distribution:${kid}:${numericDate(row.exp)}:${severity}`,
      data: { kind: "distribution", productName: name, daysLeft, expiresAt: row.exp.toISOString() },
      at: now,
    });
    return false;
  });
}
