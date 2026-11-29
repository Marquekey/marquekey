import type { EmissionReportSource } from "@marquekey/db/enterprise/emission-reports";
import { emissionReports } from "@marquekey/db/enterprise/emission-reports";
import { resellerIssuers } from "@marquekey/db/enterprise/resellers";
import { resellers } from "@marquekey/db/resellers";
import { revokedIssuers, roots } from "@marquekey/db/trust";
import { FormatError } from "@marquekey/format/sign";
import { CLOCK_TOLERANCE_SECONDS } from "@marquekey/format/verify";
import { defineMessage } from "@marquekey/i18n";
import { newId } from "@marquekey/platform/ids";
import { fromNumericDate, numericDate } from "@marquekey/platform/time";
import { emissionEnvelopeOf, readEmissionReport } from "@marquekey/root-signing";
import { and, asc, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { principalActor, recordEvent, recordForPrincipal } from "../../audit/audit.service.ts";
import { type Actor, type Deps, type Principal, scopeOf, type TenantScope, type Tx } from "../../infra/context.ts";
import { csvLine } from "../../infra/csv.ts";
import { AppError } from "../../infra/errors.ts";
import { OutboundError } from "../../infra/outbound-http.ts";
import { afterPosition, type Keyset, orderOf, type PageRequest, pageWindow, toPage } from "../../infra/pagination.ts";
import { readSettings } from "../../infra/settings.ts";
import { PERIOD_PATTERN, periodOf } from "../../reports/reports.period.ts";
import { EmissionData } from "../../reports/reports.signed.ts";
import { serverOriginOf } from "../../reseller-exchange/reseller-exchange.service.ts";
import { revokedOf, sealFor } from "../../trust/trust.service.ts";
import { ownedReseller, type ResellerRow, resellerScope, viewOf } from "../resellers/resellers.service.ts";

type ReportRow = typeof emissionReports.$inferSelect;

const RESELLER_MISMATCH = "reseller_mismatch";
const ISSUER_REVOKED = "issuer_revoked";
const ISSUER_EXPIRED = "issuer_expired";
const PERIOD_NOT_CLOSED = "not_yet_valid";
const UNREADABLE = "malformed";
const SIGNED_REPORT_PATH = "/v1/reports/emission/signed";
const EMPTY_DATA = {};

const REPORTS_ORDER: Keyset = { sort: emissionReports.createdAt, id: emissionReports.id, direction: "desc" };

const PulledReport = z.object({ bundle: z.string() });

export function reportPullKeyAad(scope: TenantScope, resellerId: string): string {
  return `resellers.report_pull_key:${scope.vendorId}:${scope.productId}:${scope.mode}:${resellerId}`;
}

function reportsOf(reseller: ResellerRow) {
  return and(
    eq(emissionReports.vendorId, reseller.vendorId),
    eq(emissionReports.productId, reseller.productId),
    eq(emissionReports.mode, reseller.mode),
    eq(emissionReports.resellerId, reseller.id),
  );
}

function reportView(row: ReportRow) {
  return {
    id: row.id,
    resellerId: row.resellerId,
    period: row.period,
    source: row.source,
    status: row.status,
    failureCode: row.failureCode,
    issuerKid: row.issuerKid,
    verifiedAt: row.verifiedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    data: row.status === "invalid" ? null : EmissionData.parse(row.data),
  };
}

export async function hasValidReport(db: Deps["db"] | Tx, reseller: ResellerRow, period: string) {
  const [row] = await db
    .select({ id: emissionReports.id })
    .from(emissionReports)
    .where(and(reportsOf(reseller), eq(emissionReports.period, period), eq(emissionReports.status, "valid")));
  return row !== undefined;
}

async function verifyingRoots(tx: Tx, scope: TenantScope) {
  const rows = await tx
    .select({ publicKey: roots.publicKey })
    .from(roots)
    .where(
      and(
        eq(roots.vendorId, scope.vendorId),
        eq(roots.productId, scope.productId),
        eq(roots.mode, scope.mode),
        inArray(roots.status, ["active", "retired"]),
      ),
    );
  return rows.map((row) => row.publicKey);
}

async function isIssuerOfReseller(tx: Tx, reseller: ResellerRow, kid: string) {
  const [row] = await tx
    .select({ kid: resellerIssuers.kid })
    .from(resellerIssuers)
    .where(
      and(
        eq(resellerIssuers.vendorId, reseller.vendorId),
        eq(resellerIssuers.productId, reseller.productId),
        eq(resellerIssuers.mode, reseller.mode),
        eq(resellerIssuers.resellerId, reseller.id),
        eq(resellerIssuers.kid, kid),
      ),
    );
  return row !== undefined;
}

async function revocationOf(tx: Tx, scope: TenantScope, kid: string) {
  const [row] = await tx
    .select({ revokedAt: revokedIssuers.revokedAt })
    .from(revokedIssuers)
    .where(and(revokedOf(scope), eq(revokedIssuers.kid, kid)))
    .limit(1);
  return row?.revokedAt ?? null;
}

async function failureOf(
  tx: Tx,
  reseller: ResellerRow,
  now: Date,
  report: Awaited<ReturnType<typeof readEmissionReport>>,
) {
  const { claims, issuer } = report;
  if (claims.sub !== reseller.id || !(await isIssuerOfReseller(tx, reseller, claims.iss))) {
    return RESELLER_MISMATCH;
  }
  const signedAt = fromNumericDate(claims.iat);
  const period = periodOf(now, claims.period);
  const isSignedOutsideItsCertificate =
    claims.iat < issuer.nbf - CLOCK_TOLERANCE_SECONDS || claims.iat > numericDate(now) + CLOCK_TOLERANCE_SECONDS;
  if (isSignedOutsideItsCertificate || period.to > now || period.to > signedAt) {
    return PERIOD_NOT_CLOSED;
  }
  if (numericDate(now) > issuer.exp + issuer.grace) {
    return ISSUER_EXPIRED;
  }
  const revokedAt = await revocationOf(tx, scopeOf(reseller), claims.iss);
  if (revokedAt !== null && (revokedAt < period.to || revokedAt <= signedAt)) {
    return ISSUER_REVOKED;
  }
  return EmissionData.safeParse(claims.data).success ? null : UNREADABLE;
}

async function verdictOf(deps: Deps, tx: Tx, reseller: ResellerRow, bundle: string) {
  const now = deps.now();
  try {
    const report = await readEmissionReport(bundle, {
      product: reseller.productId,
      roots: await verifyingRoots(tx, scopeOf(reseller)),
      now: numericDate(now),
    });
    const failure = await failureOf(tx, reseller, now, report);
    return failure === null ? { failure, data: EmissionData.parse(report.claims.data) } : { failure, data: EMPTY_DATA };
  } catch (error) {
    if (error instanceof FormatError) {
      return { failure: error.code, data: EMPTY_DATA };
    }
    throw error;
  }
}

function envelopeOf(bundle: string) {
  const envelope = emissionEnvelopeOf(bundle);
  const hasPeriod = typeof envelope?.period === "string" && PERIOD_PATTERN.test(envelope.period);
  return envelope && hasPeriod ? { kid: envelope.kid, period: String(envelope.period) } : null;
}

export async function storeEmissionReport(
  deps: Deps,
  tx: Tx,
  actor: Actor,
  input: { reseller: ResellerRow; bundle: string; source: EmissionReportSource; id?: string },
) {
  const { reseller, bundle, source } = input;
  const at = deps.now();
  const event = { ...resellerScope(reseller), at };
  const envelope = envelopeOf(bundle);
  if (!envelope) {
    await recordEvent(tx, actor, {
      action: "emission_report.invalid",
      ...event,
      data: { resellerId: reseller.id, source, failureCode: UNREADABLE },
    });
    return { row: null, failure: UNREADABLE };
  }
  const { failure, data } = await verdictOf(deps, tx, reseller, bundle);
  if (failure === null) {
    await tx
      .update(emissionReports)
      .set({ status: "superseded" })
      .where(
        and(reportsOf(reseller), eq(emissionReports.period, envelope.period), eq(emissionReports.status, "valid")),
      );
  }
  const [row] = await tx
    .insert(emissionReports)
    .values({
      ...resellerScope(reseller),
      id: input.id ?? newId("erp_", at),
      resellerId: reseller.id,
      period: envelope.period,
      token: bundle,
      data,
      issuerKid: envelope.kid,
      verifiedAt: at,
      source,
      status: failure === null ? "valid" : "invalid",
      failureCode: failure,
      createdAt: at,
    })
    .returning();
  const report = { resellerId: reseller.id, reportId: row?.id, period: envelope.period, source };
  await recordEvent(tx, actor, {
    action: failure === null ? "emission_report.received" : "emission_report.invalid",
    ...event,
    data: failure === null ? report : { ...report, failureCode: failure },
  });
  return { row: row as ReportRow, failure };
}

class RejectedReport extends Error {
  readonly failure: string;

  constructor(failure: string) {
    super(failure);
    this.failure = failure;
  }
}

function rejection(failure: string, reportId: string | null) {
  return new AppError(
    "emission_report_invalid",
    defineMessage("the emission report is not valid: {failure}"),
    { failure },
    { failureCode: failure, reportId },
  );
}

async function receive(
  deps: Deps,
  principal: Principal,
  id: string,
  input: { bundle: string; source: EmissionReportSource },
) {
  const reportId = newId("erp_", deps.now());
  const actor = principalActor(principal);
  try {
    return await deps.db.transaction(async (tx) => {
      const reseller = await ownedReseller(tx, principal, id, "update");
      const outcome = await storeEmissionReport(deps, tx, actor, { reseller, ...input, id: reportId });
      if (outcome.failure !== null || !outcome.row) {
        throw new RejectedReport(outcome.failure ?? UNREADABLE);
      }
      return reportView(outcome.row);
    });
  } catch (error) {
    if (!(error instanceof RejectedReport)) {
      throw error;
    }
    const keepsRow = envelopeOf(input.bundle) !== null;
    return Promise.reject(
      rejection(error.failure, keepsRow ? reportId : null).withAfterRollback(async (rootDeps) => {
        await rootDeps.db.transaction(async (tx) => {
          const reseller = await ownedReseller(tx, principal, id, "update");
          await storeEmissionReport(rootDeps, tx, actor, { reseller, ...input, id: reportId });
        });
      }),
    );
  }
}

export function uploadEmissionReport(deps: Deps, principal: Principal, id: string, bundle: string) {
  return receive(deps, principal, id, { bundle, source: "uploaded" });
}

function pullFailed(cause: string) {
  return new AppError(
    "emission_report_pull_failed",
    defineMessage("the server of the reseller did not hand over the report: {cause}"),
    { cause },
  );
}

async function fetchSignedReport(deps: Deps, reseller: ResellerRow, period: string) {
  const { reportPullUrl: url, reportPullKeyEnc: keyEnc } = reseller;
  if (!url || !keyEnc) {
    throw new AppError(
      "invalid_request",
      defineMessage("set the address and the API key of the server of the reseller first"),
    );
  }
  const apiKey = await deps.secrets.open(
    deps.db,
    { vendorId: reseller.vendorId },
    keyEnc,
    reportPullKeyAad(scopeOf(reseller), reseller.id),
  );
  const settings = await readSettings(deps.db, ["webhooks.timeoutSeconds", "webhooks.allowPrivateTargets"]);
  const target = new URL(SIGNED_REPORT_PATH, url);
  target.search = new URLSearchParams({ period, productId: reseller.productId }).toString();
  const response = await deps.outbound
    .fetch(target, {
      headers: { authorization: `Bearer ${apiKey}`, accept: "application/json" },
      timeoutMs: settings["webhooks.timeoutSeconds"] * 1000,
      allowPrivate: settings["webhooks.allowPrivateTargets"],
    })
    .catch((error: unknown) => {
      if (error instanceof OutboundError) {
        throw pullFailed(error.code);
      }
      throw error;
    });
  if (!response.ok) {
    throw pullFailed(`http_${response.status}`);
  }
  const parsed = PulledReport.safeParse(await response.json().catch(() => null));
  if (!parsed.success) {
    throw pullFailed("invalid_response");
  }
  return parsed.data.bundle;
}

export async function pullEmissionReport(deps: Deps, principal: Principal, id: string, period: string) {
  const reseller = await ownedReseller(deps.db, principal, id);
  const bundle = await fetchSignedReport(deps, reseller, period);
  return receive(deps, principal, id, { bundle, source: "pulled" });
}

export async function configureReportPull(
  deps: Deps,
  principal: Principal,
  id: string,
  input: { url: string; apiKey: string },
) {
  const url = serverOriginOf(deps, input.url);
  if (url === null) {
    throw new AppError(
      "invalid_request",
      defineMessage("url: enter the base address of the server of the reseller, like https://licenses.example.com"),
      {},
      { setting: "url" },
    );
  }
  return deps.db.transaction(async (tx) => {
    const reseller = await ownedReseller(tx, principal, id, "update");
    const aad = reportPullKeyAad(scopeOf(reseller), reseller.id);
    const [row] = await tx
      .update(resellers)
      .set({ reportPullUrl: url, reportPullKeyEnc: await sealFor(deps, tx, reseller.vendorId, input.apiKey, aad) })
      .where(eq(resellers.id, reseller.id))
      .returning();
    await recordForPrincipal(tx, principal, {
      action: "reseller.updated",
      ...resellerScope(reseller),
      resellerId: reseller.id,
      at: deps.now(),
      data: { resellerId: reseller.id, changed: ["reportPullKey", "reportPullUrl"] },
    });
    return viewOf(tx, row as ResellerRow);
  });
}

export async function listEmissionReports(deps: Deps, principal: Principal, id: string, request: PageRequest) {
  const reseller = await ownedReseller(deps.db, principal, id);
  const window = await pageWindow(deps.db, request, "erp_");
  const rows = await deps.db
    .select()
    .from(emissionReports)
    .where(and(reportsOf(reseller), afterPosition(window, REPORTS_ORDER)))
    .orderBy(...orderOf(REPORTS_ORDER))
    .limit(window.limit + 1);
  return toPage(rows, window, (row) => ({ key: row.createdAt, id: row.id }), reportView);
}

function metricRows(period: string, data: EmissionData): unknown[][] {
  return [
    [period, "licenses.active", "", data.licenses.active],
    [period, "licenses.suspended", "", data.licenses.suspended],
    [period, "licenses.created", "", data.licenses.createdInPeriod],
    [period, "licenses.ended", "", data.licenses.endedInPeriod],
    [period, "activations.active", "", data.activations.active],
    [period, "activations.created", "", data.activations.createdInPeriod],
    [period, "trials.started", "", data.trials.started],
    [period, "trials.converted", "", data.trials.converted],
    ...data.byPlan.flatMap((plan) => [
      [period, "plan.active", plan.plan, plan.active],
      [period, "plan.created", plan.plan, plan.createdInPeriod],
    ]),
    ...Object.entries(data.maxUsageObserved).map(([limit, value]) => [period, "usage.max", limit, value]),
  ];
}

export async function exportEmissionReports(deps: Deps, principal: Principal, id: string) {
  const reseller = await ownedReseller(deps.db, principal, id);
  const rows = await deps.db
    .select({ period: emissionReports.period, data: emissionReports.data })
    .from(emissionReports)
    .where(and(reportsOf(reseller), eq(emissionReports.status, "valid")))
    .orderBy(asc(emissionReports.period));
  const lines = rows.flatMap((row) => metricRows(row.period, EmissionData.parse(row.data)));
  const text = [["period", "metric", "name", "value"], ...lines].map((cells) => csvLine(cells)).join("\n");
  return { text: `${text}\n`, fileName: `emission-reports-${reseller.slug}.csv` };
}
