import { z } from "@hono/zod-openapi";
import { REPORT_RUN_KINDS, REPORT_RUN_STATUSES } from "@marquekey/db/enterprise/reports";
import { currentPrincipal, requireCredential } from "../../infra/authz.ts";
import type { App } from "../../infra/context.ts";
import {
  body,
  defineRoute,
  IdParam,
  json,
  PageQuery,
  page,
  problemResponses,
  StatusResponse,
} from "../../infra/http.ts";
import { COHORT_GROUPS } from "./reports.cohorts.ts";
import { deleteSchedule, downloadRun, getRun, listRuns, requestRun } from "./reports.runs.ts";

const Run = z
  .object({
    id: z.string(),
    kind: z.enum(REPORT_RUN_KINDS),
    months: z.number().int(),
    productId: z.string().nullable(),
    groupBy: z.enum(COHORT_GROUPS).nullable(),
    mode: z.string(),
    scheduleId: z.string().nullable(),
    schedule: z.string().nullable(),
    recipients: z.array(z.string()),
    status: z.enum(REPORT_RUN_STATUSES),
    sha256: z.string().nullable(),
    expiresAt: z.string().nullable(),
    createdAt: z.string(),
  })
  .openapi("ReportRun");

const KindParam = z.object({ kind: z.enum(REPORT_RUN_KINDS) });

const RunInput = z
  .strictObject({
    months: z.number().int().min(1).optional(),
    productId: z.string().max(64).optional(),
    groupBy: z.enum(COHORT_GROUPS).optional(),
    schedule: z.string().max(100).optional(),
    recipients: z.array(z.email().max(254)).max(50).optional(),
  })
  .openapi("ReportRunInput", {
    example: { months: 12, groupBy: "plan" },
  });

const request = defineRoute({
  method: "post",
  path: "/v1/reports/advanced/{kind}",
  operationId: "reports.requestAdvanced",
  policy: requireCredential,
  capability: "reports.advanced",
  description:
    "Queues the report to be built by a job and returns the run. With schedule (five-field cron, UTC) it saves a schedule instead: every due tick makes a run and emails the recipients, who must be users of the organization. Amounts are estimates.",
  request: { params: KindParam, ...body(RunInput) },
  responses: { 201: json(Run), ...problemResponses },
});

const list = defineRoute({
  method: "get",
  path: "/v1/reports/runs",
  operationId: "reports.listRuns",
  policy: requireCredential,
  capability: "reports.advanced",
  whenLocked: "open",
  request: { query: PageQuery.extend({ kind: z.enum(REPORT_RUN_KINDS).optional() }) },
  responses: { 200: json(page(Run)), ...problemResponses },
});

const get = defineRoute({
  method: "get",
  path: "/v1/reports/runs/{id}",
  operationId: "reports.getRun",
  policy: requireCredential,
  capability: "reports.advanced",
  whenLocked: "open",
  request: { params: IdParam },
  responses: { 200: json(Run), ...problemResponses },
});

const download = defineRoute({
  method: "get",
  path: "/v1/reports/runs/{id}/download",
  operationId: "reports.downloadRun",
  policy: requireCredential,
  capability: "reports.advanced",
  whenLocked: "open",
  description:
    "The decrypted CSV while the run is ready and not expired. Its SHA-256 is in the x-content-sha256 header.",
  request: { params: IdParam },
  responses: { 200: { description: "CSV with the rows of the report" }, ...problemResponses },
});

const schedules = defineRoute({
  method: "get",
  path: "/v1/reports/schedules",
  operationId: "reports.listSchedules",
  policy: requireCredential,
  capability: "reports.advanced",
  whenLocked: "open",
  request: { query: PageQuery.extend({ kind: z.enum(REPORT_RUN_KINDS).optional() }) },
  responses: { 200: json(page(Run)), ...problemResponses },
});

const removeSchedule = defineRoute({
  method: "delete",
  path: "/v1/reports/schedules/{id}",
  operationId: "reports.deleteSchedule",
  policy: requireCredential,
  capability: "reports.advanced",
  whenLocked: "open",
  request: { params: IdParam },
  responses: { 200: json(StatusResponse), ...problemResponses },
});

export function registerRoutes(app: App) {
  app.openapi(request, async (c) =>
    c.json(await requestRun(c.var.deps, currentPrincipal(c), c.req.valid("param").kind, c.req.valid("json")), 201),
  );
  app.openapi(list, async (c) =>
    c.json(await listRuns(c.var.deps, currentPrincipal(c), c.req.valid("query"), false), 200),
  );
  app.openapi(get, async (c) => c.json(await getRun(c.var.deps, currentPrincipal(c), c.req.valid("param").id), 200));
  app.openapi(download, async (c) => {
    const file = await downloadRun(c.var.deps, currentPrincipal(c), c.req.valid("param").id);
    return c.body(file.text, 200, {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="${file.fileName}"`,
      "x-content-sha256": file.sha256,
      "cache-control": "no-store",
    });
  });
  app.openapi(schedules, async (c) =>
    c.json(await listRuns(c.var.deps, currentPrincipal(c), c.req.valid("query"), true), 200),
  );
  app.openapi(removeSchedule, async (c) => {
    await deleteSchedule(c.var.deps, currentPrincipal(c), c.req.valid("param").id);
    return c.json({ status: true as const }, 200);
  });
}
