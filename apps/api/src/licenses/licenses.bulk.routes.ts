import { currentPrincipal, requireCredential } from "../infra/authz.ts";
import type { App } from "../infra/context.ts";
import { body, defineRoute, IdParam, json, problemResponses } from "../infra/http.ts";
import { BulkApplyInput, BulkOperation, BulkPreview, BulkPreviewInput } from "./licenses.bulk.schemas.ts";
import { applyBulk, getBulk, previewBulk } from "./licenses.bulk.service.ts";

const preview = defineRoute({
  method: "post",
  path: "/v1/licenses/bulk/preview",
  operationId: "licenses.bulkPreview",
  policy: requireCredential,
  secrets: ["previewToken"],
  request: body(BulkPreviewInput),
  responses: { 200: json(BulkPreview), ...problemResponses },
});

const apply = defineRoute({
  method: "post",
  path: "/v1/licenses/bulk",
  operationId: "licenses.bulkApply",
  policy: requireCredential,
  secrets: ["previewToken"],
  request: body(BulkApplyInput),
  responses: { 201: json(BulkOperation), ...problemResponses },
});

const get = defineRoute({
  method: "get",
  path: "/v1/licenses/bulk/{id}",
  operationId: "licenses.bulkGet",
  policy: requireCredential,
  request: { params: IdParam },
  responses: { 200: json(BulkOperation), ...problemResponses },
});

export function registerRoutes(app: App) {
  app.openapi(preview, async (c) =>
    c.json(await previewBulk(c.var.deps, currentPrincipal(c), c.req.valid("json")), 200),
  );
  app.openapi(apply, async (c) =>
    c.json(await applyBulk(c.var.deps, currentPrincipal(c), c.req.valid("json").previewToken), 201),
  );
  app.openapi(get, async (c) => c.json(await getBulk(c.var.deps, currentPrincipal(c), c.req.valid("param").id), 200));
}
