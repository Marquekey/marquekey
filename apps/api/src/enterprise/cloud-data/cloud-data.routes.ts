import { requestExport } from "../../cloud-data/cloud-data.export.ts";
import { DataExport, ExportInput } from "../../cloud-data/cloud-data.schemas.ts";
import { currentPrincipal, requireCookieSession } from "../../infra/authz.ts";
import type { App } from "../../infra/context.ts";
import { body, defineRoute, json, problemResponses } from "../../infra/http.ts";

const create = defineRoute({
  method: "post",
  path: "/v1/cloud/exports",
  operationId: "dataExports.create",
  policy: requireCookieSession,
  capability: "data.portability",
  secrets: ["passphrase"],
  description: "Starts an export of the data of the vendor, encrypted with age to a passphrase or a recipient.",
  request: body(ExportInput),
  responses: { 201: json(DataExport), ...problemResponses },
});

export function registerRoutes(app: App) {
  app.openapi(create, async (c) =>
    c.json(await requestExport(c.var.deps, currentPrincipal(c), c.req.valid("json")), 201),
  );
}
