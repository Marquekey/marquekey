import { activations } from "@marquekey/db/activations";
import { events } from "@marquekey/db/events";
import { licenses } from "@marquekey/db/licenses";
import { ISSUER_TYP } from "@marquekey/format/schemas";
import { parseCompactJws, publicKeyToJwk } from "@marquekey/format/sign";
import { defineMessage } from "@marquekey/i18n";
import { testOrLive } from "@marquekey/platform/modes";
import { numericDate } from "@marquekey/platform/time";
import { emissionBundleOf, signEmissionReport } from "@marquekey/root-signing";
import { and, eq, gte, inArray, lt, sql } from "drizzle-orm";
import { z } from "zod";
import type { Deps, Principal, TenantScope } from "../infra/context.ts";
import { scopeOf } from "../infra/context.ts";
import { AppError } from "../infra/errors.ts";
import { ownedProduct } from "../infra/products.ts";
import { resellerMatches } from "../infra/scope.ts";
import { type LicenseScope, visibleLicenses } from "../licenses/licenses.view.ts";
import { exchangeResellerId } from "../reseller-exchange/reseller-exchange.service.ts";
import { activeSigner } from "../trust/trust.sign.ts";
import { emissionReport } from "./reports.emission.ts";
import { type Period, periodOf } from "./reports.period.ts";
import { trialsReport } from "./reports.trials.ts";

const REPORT_SIGNING_CAPABILITY = "report.sign";
const LICENSE_END_EVENTS = ["license.revoked", "license.expired"] as const;

const Count = z.number().int().nonnegative();

export const EmissionData = z.object({
  generatedAt: z.iso.datetime(),
  licenses: z.object({ active: Count, suspended: Count, createdInPeriod: Count, endedInPeriod: Count }),
  activations: z.object({ active: Count, createdInPeriod: Count }),
  byPlan: z.array(z.object({ plan: z.string(), active: Count, createdInPeriod: Count })),
  maxUsageObserved: z.record(z.string(), Count),
  trials: z.object({ started: Count, converted: Count }),
});

export type EmissionData = z.infer<typeof EmissionData>;

export function previousPeriod(now: Date): Period {
  const month = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
  return periodOf(now, month.toISOString().slice(0, 7));
}

async function countsInPeriod(deps: Pick<Deps, "db">, view: LicenseScope, productId: string, period: Period) {
  const [activationRow] = await deps.db
    .select({ created: sql<number>`count(*)::int` })
    .from(activations)
    .innerJoin(
      licenses,
      and(
        eq(licenses.vendorId, activations.vendorId),
        eq(licenses.productId, activations.productId),
        eq(licenses.mode, activations.mode),
        eq(licenses.id, activations.licenseId),
      ),
    )
    .where(
      and(
        visibleLicenses(view),
        eq(licenses.productId, productId),
        gte(activations.firstSeenAt, period.from),
        lt(activations.firstSeenAt, period.to),
      ),
    );
  const [endRow] = await deps.db
    .select({ ended: sql<number>`count(distinct ${events.licenseId})::int` })
    .from(events)
    .where(
      and(
        eq(events.vendorId, view.vendorId),
        eq(events.productId, productId),
        eq(events.mode, view.mode),
        resellerMatches(events.resellerId, view),
        inArray(events.action, [...LICENSE_END_EVENTS]),
        gte(events.at, period.from),
        lt(events.at, period.to),
      ),
    );
  return { activationsCreated: activationRow?.created ?? 0, licensesEnded: endRow?.ended ?? 0 };
}

async function emissionData(deps: Deps, view: LicenseScope, productId: string, period: Period): Promise<EmissionData> {
  const filter = { productId, period: period.label };
  const [report, trials, counts] = await Promise.all([
    emissionReport(deps, view, filter, "write"),
    trialsReport(deps, view, filter, "write"),
    countsInPeriod(deps, view, productId, period),
  ]);
  const byPlan = new Map<string, EmissionData["byPlan"][number]>();
  for (const row of report.byPlan) {
    const plan = byPlan.get(row.planId) ?? { plan: row.planName, active: 0, createdInPeriod: 0 };
    plan.active += row.active;
    plan.createdInPeriod += row.created;
    byPlan.set(row.planId, plan);
  }
  return {
    generatedAt: deps.now().toISOString(),
    licenses: {
      active: report.totals.active,
      suspended: report.totals.suspended,
      createdInPeriod: report.totals.created,
      endedInPeriod: counts.licensesEnded,
    },
    activations: { active: report.totals.activations, createdInPeriod: counts.activationsCreated },
    byPlan: [...byPlan.values()],
    maxUsageObserved: Object.fromEntries(report.maxUsageObserved.map((row) => [row.limit, row.maxObserved])),
    trials: { started: trials.totals.started, converted: trials.totals.converted },
  };
}

function assertCanSignReports(certificate: string) {
  const { cap } = parseCompactJws(certificate, ISSUER_TYP).payload;
  if (!Array.isArray(cap) || !cap.includes(REPORT_SIGNING_CAPABILITY)) {
    throw new AppError(
      "reseller_certificate_missing",
      defineMessage("the certificate of the active issuer does not carry report.sign"),
    );
  }
}

export async function signEmissionBundle(
  deps: Deps,
  view: LicenseScope,
  input: { scope: TenantScope; sub: string; period: string },
) {
  const { scope, sub } = input;
  const period = periodOf(deps.now(), input.period);
  if (period.to > deps.now()) {
    throw new AppError("invalid_request", defineMessage("the period {period} is not closed yet"), {
      period: period.label,
    });
  }
  const data = await emissionData(deps, view, scope.productId, period);
  return deps.db.transaction(async (tx) => {
    const signer = await activeSigner(deps, tx, scope, view.resellerId);
    assertCanSignReports(signer.certificate);
    const token = await signEmissionReport((message) => signer.key.sign(message), {
      kid: signer.kid,
      product: scope.productId,
      mode: testOrLive(scope.mode),
      sub,
      period: period.label,
      data,
      now: numericDate(deps.now()),
      verifyWith: publicKeyToJwk(Buffer.from(await signer.key.publicKey(), "base64url")),
    });
    return {
      bundle: emissionBundleOf(signer.certificate, token),
      resellerId: sub,
      period: period.label,
      kid: signer.kid,
    };
  });
}

export async function signedEmissionReport(
  deps: Deps,
  principal: Principal,
  filter: { period: string; productId: string },
) {
  await ownedProduct(deps.db, principal, filter.productId);
  const scope = scopeOf({ vendorId: principal.vendorId, productId: filter.productId, mode: principal.mode });
  const sub = principal.resellerId ?? (await exchangeResellerId(deps.db, scope));
  if (sub === null) {
    throw new AppError(
      "reseller_certificate_missing",
      defineMessage("connect the exchange with the vendor first, so that this server knows its reseller id"),
    );
  }
  return signEmissionBundle(deps, principal, { scope, sub, period: filter.period });
}
