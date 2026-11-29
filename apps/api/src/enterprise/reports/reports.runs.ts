import { createHash } from "node:crypto";
import { type ReportRunKind, reportRuns } from "@marquekey/db/enterprise/reports";
import { memberships } from "@marquekey/db/members";
import { users } from "@marquekey/db/users";
import { type ApiMessage, defineMessage } from "@marquekey/i18n";
import { newId } from "@marquekey/platform/ids";
import { addHours } from "@marquekey/platform/time";
import { and, asc, eq, inArray, isNotNull, isNull, lte, notInArray, sql } from "drizzle-orm";
import { recordForPrincipal } from "../../audit/audit.service.ts";
import { capabilityStatus } from "../../capabilities/capabilities.service.ts";
import { mayActInLive } from "../../infra/authz.ts";
import type { BaseDeps, Deps, Principal, Tx } from "../../infra/context.ts";
import { cronScheduleError, nextCronRun } from "../../infra/cron.ts";
import { csvLine } from "../../infra/csv.ts";
import { withVendor } from "../../infra/db.ts";
import { AppError, failureOf } from "../../infra/errors.ts";
import { enqueueEmail } from "../../infra/mailer.ts";
import { afterPosition, orderOf, type PageRequest, pageWindow, toPage } from "../../infra/pagination.ts";
import { ownedProduct } from "../../infra/products.ts";
import { readVendorSettings, vendorSetting } from "../../infra/settings.ts";
import { assertOwnerProof } from "../../sessions/sessions.service.ts";
import { dashboardLink } from "../../users/users.service.ts";
import { churnReport } from "./reports.churn.ts";
import { type CohortGroup, cohortsReport } from "./reports.cohorts.ts";
import { mrrMovementsReport } from "./reports.mrr.ts";
import { trialFunnelReport } from "./reports.trial-funnel.ts";
import type { ReportTable } from "./reports.window.ts";

const ORDER = { sort: reportRuns.createdAt, id: reportRuns.id, direction: "desc" } as const;

type RunRow = typeof reportRuns.$inferSelect;

export interface StoredParams {
  months: number;
  productId: string | null;
  groupBy: CohortGroup;
  scopeMode: string;
  scheduleId?: string;
}

export interface RunInput {
  months?: number | undefined;
  productId?: string | undefined;
  groupBy?: CohortGroup | undefined;
  schedule?: string | undefined;
  recipients?: string[] | undefined;
}

export const DEFAULT_MONTHS = 12;

const KIND_LINES: Record<ReportRunKind, ApiMessage> = {
  cohorts: defineMessage("The cohorts report finished."),
  trial_funnel: defineMessage("The trial funnel report finished."),
  churn: defineMessage("The churn report finished."),
  mrr_movements: defineMessage("The MRR movements report finished."),
};

export function reportRunAad(row: { id: string }) {
  return `report_runs.bytes_enc:${row.id}`;
}

export function assertVendorWide(principal: Principal) {
  if (principal.resellerId !== null || principal.productIds) {
    throw new AppError("forbidden", defineMessage("your role or scopes do not allow this action"));
  }
}

function paramsOf(row: RunRow): StoredParams {
  return row.params as unknown as StoredParams;
}

export function runView(row: RunRow) {
  const params = paramsOf(row);
  return {
    id: row.id,
    kind: row.kind,
    months: params.months,
    productId: params.productId,
    groupBy: row.kind === "cohorts" ? params.groupBy : null,
    mode: params.scopeMode,
    scheduleId: params.scheduleId ?? null,
    schedule: row.schedule,
    recipients: row.recipients,
    status: row.status,
    sha256: row.fileSha256,
    expiresAt: row.expiresAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

function notFound() {
  return new AppError("not_found", defineMessage("this report does not exist, is not ready or has expired"));
}

async function memberEmails(db: BaseDeps["db"] | Tx, vendorId: string): Promise<Set<string>> {
  const rows = await db
    .select({ email: users.email })
    .from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId))
    .where(eq(memberships.vendorId, vendorId));
  return new Set(rows.map((row) => row.email.toLowerCase()));
}

export async function requestRun(deps: Deps, principal: Principal, kind: ReportRunKind, input: RunInput) {
  assertVendorWide(principal);
  if (!principal.apiKey) {
    await assertOwnerProof(deps, principal);
  }
  const limits = await readVendorSettings(deps.db, principal.vendorId, [
    "reports.advanced.maxMonths",
    "reports.advanced.maxSchedules",
    "reports.advanced.maxRecipients",
  ]);
  const months = input.months ?? Math.min(DEFAULT_MONTHS, limits["reports.advanced.maxMonths"]);
  if (months > limits["reports.advanced.maxMonths"]) {
    throw new AppError(
      "invalid_request",
      defineMessage("months: at most {max}"),
      {
        max: limits["reports.advanced.maxMonths"],
      },
      { setting: "months" },
    );
  }
  if (input.groupBy !== undefined && kind !== "cohorts") {
    throw new AppError("invalid_request", defineMessage("groupBy only applies to the cohorts report"));
  }
  if (input.productId !== undefined) {
    await ownedProduct(deps.db, principal, input.productId);
  }
  const recipients = [...new Set((input.recipients ?? []).map((email) => email.trim().toLowerCase()))];
  if (input.schedule === undefined && recipients.length > 0) {
    throw new AppError("invalid_request", defineMessage("recipients only apply to a scheduled report"));
  }
  if (input.schedule !== undefined) {
    const problem = cronScheduleError(input.schedule);
    if (problem) {
      throw new AppError("invalid_request", problem.message, problem.values);
    }
    if (recipients.length > limits["reports.advanced.maxRecipients"]) {
      throw new AppError(
        "invalid_request",
        defineMessage("recipients: at most {max}"),
        {
          max: limits["reports.advanced.maxRecipients"],
        },
        { setting: "recipients" },
      );
    }
    const members = await memberEmails(deps.db, principal.vendorId);
    const outsiders = recipients.filter((email) => !members.has(email));
    if (outsiders.length > 0) {
      throw new AppError(
        "invalid_request",
        defineMessage("recipients: only users of this organization can receive reports"),
        {},
        { setting: "recipients" },
      );
    }
  }
  const params: StoredParams = {
    months,
    productId: input.productId ?? null,
    groupBy: input.groupBy ?? "none",
    scopeMode: principal.mode,
  };
  const at = deps.now();
  return deps.db.transaction(async (tx) => {
    if (input.schedule !== undefined) {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`report_schedules:${principal.vendorId}`}))`);
      const [held] = await tx
        .select({ total: sql<number>`count(*)::int` })
        .from(reportRuns)
        .where(and(eq(reportRuns.vendorId, principal.vendorId), isNotNull(reportRuns.schedule)));
      if ((held?.total ?? 0) >= limits["reports.advanced.maxSchedules"]) {
        throw new AppError(
          "invalid_request",
          defineMessage("schedules: at most {max}"),
          {
            max: limits["reports.advanced.maxSchedules"],
          },
          { setting: "schedule" },
        );
      }
    }
    const [row] = await tx
      .insert(reportRuns)
      .values({
        id: newId("rpr_", at),
        vendorId: principal.vendorId,
        kind,
        params: { ...params },
        schedule: input.schedule ?? null,
        recipients,
        status: "pending",
        createdAt: at,
      })
      .returning();
    if (!row) {
      throw new Error("the report run was not stored");
    }
    await recordForPrincipal(tx, principal, {
      action: input.schedule === undefined ? "report.requested" : "report.scheduled",
      vendorId: principal.vendorId,
      at,
      data: reportEventData(row, recipients.length),
    });
    return runView(row);
  });
}

function reportEventData(row: RunRow, recipients: number) {
  const params = paramsOf(row);
  return {
    runId: row.id,
    kind: row.kind,
    mode: params.scopeMode,
    productId: params.productId ?? null,
    schedule: row.schedule,
    recipients,
  };
}

export async function listRuns(
  deps: Pick<BaseDeps, "db">,
  principal: Principal,
  request: PageRequest & { kind?: ReportRunKind | undefined },
  schedules: boolean,
) {
  assertVendorWide(principal);
  const window = await pageWindow(deps.db, request, "rpr_");
  const rows = await deps.db
    .select()
    .from(reportRuns)
    .where(
      and(
        eq(reportRuns.vendorId, principal.vendorId),
        schedules ? isNotNull(reportRuns.schedule) : isNull(reportRuns.schedule),
        request.kind ? eq(reportRuns.kind, request.kind) : undefined,
        afterPosition(window, ORDER),
      ),
    )
    .orderBy(...orderOf(ORDER))
    .limit(window.limit + 1);
  return toPage(rows, window, (row) => ({ key: row.createdAt, id: row.id }), runView);
}

async function ownedRun(deps: Pick<BaseDeps, "db">, principal: Principal, id: string): Promise<RunRow> {
  assertVendorWide(principal);
  const [row] = await deps.db
    .select()
    .from(reportRuns)
    .where(and(eq(reportRuns.vendorId, principal.vendorId), eq(reportRuns.id, id)));
  if (!row) {
    throw notFound();
  }
  return row;
}

export async function getRun(deps: Pick<BaseDeps, "db">, principal: Principal, id: string) {
  const row = await ownedRun(deps, principal, id);
  return runView(row);
}

export async function deleteSchedule(deps: Pick<BaseDeps, "db" | "now">, principal: Principal, id: string) {
  const row = await ownedRun(deps, principal, id);
  if (row.schedule === null) {
    throw notFound();
  }
  await deps.db.transaction(async (tx) => {
    await tx.delete(reportRuns).where(and(eq(reportRuns.vendorId, row.vendorId), eq(reportRuns.id, row.id)));
    await recordForPrincipal(tx, principal, {
      action: "report.schedule_deleted",
      vendorId: row.vendorId,
      at: deps.now(),
      data: reportEventData(row, row.recipients.length),
    });
  });
}

export async function downloadRun(deps: Deps, principal: Principal, id: string) {
  const row = await ownedRun(deps, principal, id);
  if (row.status !== "ready" || !row.bytesEnc || !row.expiresAt || row.expiresAt <= deps.now()) {
    throw notFound();
  }
  if (paramsOf(row).scopeMode === "live" && !mayActInLive(principal)) {
    throw new AppError(
      "mode_mismatch",
      defineMessage("this report has live data; use a credential with live access"),
      {},
      { mode: "live" },
    );
  }
  const text = await deps.secrets.open(deps.db, { vendorId: row.vendorId }, row.bytesEnc, reportRunAad(row));
  await deps.db.transaction((tx) =>
    recordForPrincipal(tx, principal, {
      action: "report.downloaded",
      vendorId: row.vendorId,
      at: deps.now(),
      data: { ...reportEventData(row, row.recipients.length), sha256: row.fileSha256 ?? "" },
    }),
  );
  return {
    text,
    sha256: row.fileSha256 ?? "",
    fileName: `marquekey-report-${row.kind}-${row.id}.csv`,
  };
}

async function build(tx: Tx, row: RunRow, now: Date): Promise<ReportTable> {
  const params = paramsOf(row);
  const scope = { vendorId: row.vendorId, mode: params.scopeMode as Principal["mode"], productId: params.productId };
  switch (row.kind) {
    case "cohorts":
      return cohortsReport(tx, scope, { months: params.months, group: params.groupBy }, now);
    case "trial_funnel":
      return trialFunnelReport(tx, scope, { months: params.months }, now);
    case "churn":
      return churnReport(tx, scope, { months: params.months }, now);
    case "mrr_movements":
      return mrrMovementsReport(tx, scope, { months: params.months }, now);
  }
}

export function csvOf(table: ReportTable): string {
  return `${[csvLine(table.header), ...table.rows.map((cells) => csvLine(cells))].join("\n")}\n`;
}

async function notifyRecipients(tx: Tx, deps: Deps, row: RunRow, expiresAt: Date) {
  if (row.recipients.length === 0) {
    return;
  }
  const members = await memberEmails(tx, row.vendorId);
  const params = paramsOf(row);
  for (const email of row.recipients.filter((candidate) => members.has(candidate))) {
    await enqueueEmail(tx, deps, {
      to: email,
      locale: null,
      vendor: { id: row.vendorId, mode: params.scopeMode === "live" ? "live" : "test" },
      subject: defineMessage("Your advanced report is ready"),
      values: { until: expiresAt.toISOString().slice(0, 16).replace("T", " ") },
      lines: [KIND_LINES[row.kind], defineMessage("The file stays available until {until} UTC.")],
      action: {
        label: defineMessage("Open the report"),
        url: dashboardLink(deps.config.MARQUEKEY_PUBLIC_URL, "/reports/advanced", { run: row.id }),
      },
    });
  }
}

async function processRun(base: Deps, id: string, vendorId: string): Promise<"done" | "skipped"> {
  const deps = await withVendor(base, vendorId);
  if ((await capabilityStatus(deps, "reports.advanced", vendorId)) !== "enabled") {
    return "skipped";
  }
  const ttl = await vendorSetting(deps.db, vendorId, "reports.advanced.ttlHours");
  try {
    await deps.db.transaction(async (tx) => {
      const [row] = await tx
        .select()
        .from(reportRuns)
        .where(
          and(
            eq(reportRuns.vendorId, vendorId),
            eq(reportRuns.id, id),
            eq(reportRuns.status, "pending"),
            isNull(reportRuns.schedule),
          ),
        )
        .for("update", { skipLocked: true });
      if (!row) {
        return;
      }
      const at = deps.now();
      const text = csvOf(await build(tx, row, at));
      const expiresAt = addHours(at, ttl);
      await tx
        .update(reportRuns)
        .set({
          status: "ready",
          fileSha256: createHash("sha256").update(text, "utf8").digest("hex"),
          bytesEnc: await deps.secrets.seal(tx, { vendorId }, text, reportRunAad(row)),
          expiresAt,
        })
        .where(and(eq(reportRuns.vendorId, vendorId), eq(reportRuns.id, id)));
      await notifyRecipients(tx, deps, row, expiresAt);
    });
  } catch (error) {
    await deps.db
      .update(reportRuns)
      .set({ status: "failed", expiresAt: addHours(deps.now(), ttl) })
      .where(and(eq(reportRuns.vendorId, vendorId), eq(reportRuns.id, id), eq(reportRuns.status, "pending")));
    deps.log("reports.run_failed", { runId: id, vendorId, ...failureOf(error) });
  }
  return "done";
}

async function spawnScheduled(base: Deps, id: string, vendorId: string): Promise<boolean> {
  const deps = await withVendor(base, vendorId);
  if ((await capabilityStatus(deps, "reports.advanced", vendorId)) !== "enabled") {
    return false;
  }
  return deps.db.transaction(async (tx) => {
    const [template] = await tx
      .select()
      .from(reportRuns)
      .where(and(eq(reportRuns.vendorId, vendorId), eq(reportRuns.id, id), isNotNull(reportRuns.schedule)))
      .for("update", { skipLocked: true });
    if (!template?.schedule) {
      return false;
    }
    const [latest] = await tx
      .select({ at: sql<Date | null>`max(${reportRuns.createdAt})` })
      .from(reportRuns)
      .where(and(eq(reportRuns.vendorId, vendorId), sql`${reportRuns.params} ->> 'scheduleId' = ${template.id}`));
    const at = deps.now();
    const next = nextCronRun(template.schedule, "UTC", latest?.at ? new Date(latest.at) : template.createdAt);
    if (!next || next > at) {
      return false;
    }
    await tx.insert(reportRuns).values({
      id: newId("rpr_", at),
      vendorId,
      kind: template.kind,
      params: { ...paramsOf(template), scheduleId: template.id },
      schedule: null,
      recipients: template.recipients,
      status: "pending",
      createdAt: at,
    });
    return true;
  });
}

async function expireRuns(deps: Deps): Promise<number> {
  const expired = await deps.db
    .delete(reportRuns)
    .where(
      and(
        isNull(reportRuns.schedule),
        inArray(reportRuns.status, ["ready", "failed"]),
        lte(reportRuns.expiresAt, deps.now()),
      ),
    )
    .returning({ id: reportRuns.id });
  return expired.length;
}

export async function runReports(deps: Deps): Promise<number> {
  await expireRuns(deps);
  const seen: string[] = [];
  let work = 0;
  const templates = await deps.db
    .select({ id: reportRuns.id, vendorId: reportRuns.vendorId })
    .from(reportRuns)
    .where(isNotNull(reportRuns.schedule))
    .orderBy(asc(reportRuns.createdAt), asc(reportRuns.id));
  for (const template of templates) {
    try {
      if (await spawnScheduled(deps, template.id, template.vendorId)) {
        work += 1;
      }
    } catch (error) {
      deps.log("reports.schedule_failed", { runId: template.id, vendorId: template.vendorId, ...failureOf(error) });
    }
  }
  for (;;) {
    const [next] = await deps.db
      .select({ id: reportRuns.id, vendorId: reportRuns.vendorId })
      .from(reportRuns)
      .where(
        and(
          eq(reportRuns.status, "pending"),
          isNull(reportRuns.schedule),
          seen.length > 0 ? notInArray(reportRuns.id, seen) : undefined,
        ),
      )
      .orderBy(asc(reportRuns.createdAt), asc(reportRuns.id))
      .limit(1);
    if (!next) {
      return work;
    }
    seen.push(next.id);
    if ((await processRun(deps, next.id, next.vendorId)) === "done") {
      work += 1;
    }
  }
}
