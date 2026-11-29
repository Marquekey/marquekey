import { currentPrincipal, requireCookieSession, requireCredential } from "../../infra/authz.ts";
import type { App } from "../../infra/context.ts";
import { body, defineRoute, IdParam, json, PageQuery, page, problemResponses } from "../../infra/http.ts";
import { Reseller } from "../resellers/resellers.schemas.ts";
import {
  EmissionReport,
  EmissionReportPull,
  EmissionReportUpload,
  ReportPullInput,
} from "./emission-reports.schemas.ts";
import {
  configureReportPull,
  exportEmissionReports,
  listEmissionReports,
  pullEmissionReport,
  uploadEmissionReport,
} from "./emission-reports.service.ts";

const list = defineRoute({
  method: "get",
  path: "/v1/resellers/{id}/emission-reports",
  operationId: "emissionReports.list",
  policy: requireCredential,
  capability: "resellers.reports",
  whenLocked: "open",
  request: { params: IdParam, query: PageQuery },
  responses: { 200: json(page(EmissionReport)), ...problemResponses },
});

const exportCsv = defineRoute({
  method: "get",
  path: "/v1/resellers/{id}/emission-reports/export",
  operationId: "emissionReports.export",
  policy: requireCredential,
  capability: "resellers.reports",
  whenLocked: "open",
  description: "The valid reports of the reseller as CSV, one row per period and metric, to calculate royalties.",
  request: { params: IdParam },
  responses: { 200: { description: "The reports as CSV" }, ...problemResponses },
});

const upload = defineRoute({
  method: "post",
  path: "/v1/resellers/{id}/emission-reports",
  operationId: "emissionReports.upload",
  policy: requireCredential,
  capability: "resellers.reports",
  request: { params: IdParam, ...body(EmissionReportUpload) },
  responses: { 201: json(EmissionReport), ...problemResponses },
});

const pull = defineRoute({
  method: "post",
  path: "/v1/resellers/{id}/emission-reports/pull",
  operationId: "emissionReports.pull",
  policy: requireCredential,
  capability: "resellers.reports",
  request: { params: IdParam, ...body(EmissionReportPull) },
  responses: { 201: json(EmissionReport), ...problemResponses },
});

const configurePull = defineRoute({
  method: "put",
  path: "/v1/resellers/{id}/report-pull",
  operationId: "emissionReports.configurePull",
  policy: requireCookieSession,
  capability: "resellers.reports",
  secrets: ["apiKey"],
  request: { params: IdParam, ...body(ReportPullInput) },
  responses: { 200: json(Reseller), ...problemResponses },
});

export function registerRoutes(app: App) {
  app.openapi(list, async (c) =>
    c.json(
      await listEmissionReports(c.var.deps, currentPrincipal(c), c.req.valid("param").id, c.req.valid("query")),
      200,
    ),
  );
  app.openapi(exportCsv, async (c) => {
    const file = await exportEmissionReports(c.var.deps, currentPrincipal(c), c.req.valid("param").id);
    return c.body(file.text, 200, {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="${file.fileName}"`,
      "cache-control": "no-store",
    });
  });
  app.openapi(upload, async (c) =>
    c.json(
      await uploadEmissionReport(c.var.deps, currentPrincipal(c), c.req.valid("param").id, c.req.valid("json").bundle),
      201,
    ),
  );
  app.openapi(pull, async (c) =>
    c.json(
      await pullEmissionReport(c.var.deps, currentPrincipal(c), c.req.valid("param").id, c.req.valid("json").period),
      201,
    ),
  );
  app.openapi(configurePull, async (c) =>
    c.json(
      await configureReportPull(c.var.deps, currentPrincipal(c), c.req.valid("param").id, c.req.valid("json")),
      200,
    ),
  );
}
