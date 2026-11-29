import { currentPrincipal, requireCookieSession, requireCredential } from "../infra/authz.ts";
import type { App } from "../infra/context.ts";
import { body, defineRoute, IdParam, json, PageQuery, page, problemResponses, StatusResponse } from "../infra/http.ts";
import { deleteExport, exportDownload, listExports } from "./cloud-data.export.ts";
import { csvTemplate } from "./cloud-data.import.csv.ts";
import { applyImport, cancelImport, createImport, getImport, listImports } from "./cloud-data.import.ts";
import { cancelMove, finishMove, getMove, startMove } from "./cloud-data.move.ts";
import { DataExport, DataImport, ImportUpload, Move, MoveInput, OpeningKeyInput } from "./cloud-data.schemas.ts";

const listExportsRoute = defineRoute({
  method: "get",
  path: "/v1/cloud/exports",
  operationId: "dataExports.list",
  policy: requireCookieSession,
  request: { query: PageQuery },
  responses: { 200: json(page(DataExport)), ...problemResponses },
});

const download = defineRoute({
  method: "get",
  path: "/v1/cloud/exports/{id}/download",
  operationId: "dataExports.download",
  policy: requireCredential,
  description: "The encrypted export file (tar.zst encrypted with age) while it is ready and not expired.",
  request: { params: IdParam },
  responses: { 200: { description: "Encrypted export" }, ...problemResponses },
});

const deleteExportRoute = defineRoute({
  method: "delete",
  path: "/v1/cloud/exports/{id}",
  operationId: "dataExports.delete",
  policy: requireCookieSession,
  description: "Cancels a pending export or deletes a generated export and its file.",
  request: { params: IdParam },
  responses: { 200: json(StatusResponse), ...problemResponses },
});

const listImportsRoute = defineRoute({
  method: "get",
  path: "/v1/cloud/imports",
  operationId: "dataImports.list",
  policy: requireCookieSession,
  request: { query: PageQuery },
  responses: { 200: json(page(DataImport)), ...problemResponses },
});

const csvTemplateRoute = defineRoute({
  method: "get",
  path: "/v1/cloud/import-templates/csv",
  operationId: "dataImports.csvTemplate",
  policy: requireCookieSession,
  description: "The CSV template of the import of licenses.",
  responses: { 200: { description: "CSV template" }, ...problemResponses },
});

const getImportRoute = defineRoute({
  method: "get",
  path: "/v1/cloud/imports/{id}",
  operationId: "dataImports.get",
  policy: requireCookieSession,
  request: { params: IdParam },
  responses: { 200: json(DataImport), ...problemResponses },
});

const upload = defineRoute({
  method: "post",
  path: "/v1/cloud/imports",
  operationId: "dataImports.create",
  policy: requireCookieSession,
  secrets: ["passphrase", "identity", "keygenToken"],
  description:
    "Uploads an export of Marquekey, a CSV (productId) or a Keygen export, or reads Keygen through its read-only API (keygenAccount and keygenToken, which are never stored), and validates it; nothing is applied until /apply.",
  request: { body: { content: { "multipart/form-data": { schema: ImportUpload } }, required: true } },
  responses: { 201: json(DataImport), ...problemResponses },
});

const cancelImportRoute = defineRoute({
  method: "delete",
  path: "/v1/cloud/imports/{id}",
  operationId: "dataImports.cancel",
  policy: requireCookieSession,
  description: "Cancels an import that was not applied and deletes its files.",
  request: { params: IdParam },
  responses: { 200: json(StatusResponse), ...problemResponses },
});

const apply = defineRoute({
  method: "post",
  path: "/v1/cloud/imports/{id}/apply",
  operationId: "dataImports.apply",
  policy: requireCookieSession,
  secrets: ["passphrase", "identity"],
  request: { params: IdParam, ...body(OpeningKeyInput) },
  responses: { 200: json(DataImport), ...problemResponses },
});

const move = defineRoute({
  method: "get",
  path: "/v1/cloud/vendor/move",
  operationId: "vendorMove.get",
  policy: requireCookieSession,
  responses: { 200: json(Move), ...problemResponses },
});

const startMoveRoute = defineRoute({
  method: "post",
  path: "/v1/cloud/vendor/move",
  operationId: "vendorMove.start",
  policy: requireCookieSession,
  secrets: ["passphrase"],
  request: body(MoveInput),
  responses: { 200: json(Move), ...problemResponses },
});

const cancelMoveRoute = defineRoute({
  method: "post",
  path: "/v1/cloud/vendor/move/cancel",
  operationId: "vendorMove.cancel",
  policy: requireCookieSession,
  responses: { 200: json(Move), ...problemResponses },
});

const finishMoveRoute = defineRoute({
  method: "post",
  path: "/v1/cloud/vendor/move/finish",
  operationId: "vendorMove.finish",
  policy: requireCookieSession,
  responses: { 200: json(Move), ...problemResponses },
});

export function registerRoutes(app: App) {
  app.openapi(listExportsRoute, async (c) =>
    c.json(await listExports(c.var.deps, currentPrincipal(c), c.req.valid("query")), 200),
  );
  app.openapi(download, async (c) => {
    const file = await exportDownload(c.var.deps, currentPrincipal(c), c.req.valid("param").id);
    return c.body(file.stream, 200, {
      "content-type": "application/octet-stream",
      "content-length": String(file.sizeBytes),
      "content-disposition": `attachment; filename="${file.fileName}"`,
      "cache-control": "no-store",
    });
  });
  app.openapi(deleteExportRoute, async (c) => {
    await deleteExport(c.var.deps, currentPrincipal(c), c.req.valid("param").id);
    return c.json({ status: true as const }, 200);
  });
  app.openapi(cancelImportRoute, async (c) => {
    await cancelImport(c.var.deps, currentPrincipal(c), c.req.valid("param").id);
    return c.json({ status: true as const }, 200);
  });
  app.openapi(listImportsRoute, async (c) =>
    c.json(await listImports(c.var.deps, currentPrincipal(c), c.req.valid("query")), 200),
  );
  app.openapi(csvTemplateRoute, (c) =>
    c.body(csvTemplate(), 200, {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": 'attachment; filename="licenses-template.csv"',
      "cache-control": "no-store",
    }),
  );
  app.openapi(getImportRoute, async (c) =>
    c.json(await getImport(c.var.deps, currentPrincipal(c), c.req.valid("param").id), 200),
  );
  app.openapi(upload, async (c) => {
    const { file, ...input } = c.req.valid("form");
    return c.json(
      await createImport(c.var.deps, currentPrincipal(c), {
        ...input,
        file: file ? new Uint8Array(await file.arrayBuffer()) : undefined,
      }),
      201,
    );
  });
  app.openapi(apply, async (c) =>
    c.json(await applyImport(c.var.deps, currentPrincipal(c), c.req.valid("param").id, c.req.valid("json")), 200),
  );
  app.openapi(move, async (c) => c.json(await getMove(c.var.deps, currentPrincipal(c)), 200));
  app.openapi(startMoveRoute, async (c) =>
    c.json(await startMove(c.var.deps, currentPrincipal(c), c.req.valid("json")), 200),
  );
  app.openapi(cancelMoveRoute, async (c) => c.json(await cancelMove(c.var.deps, currentPrincipal(c)), 200));
  app.openapi(finishMoveRoute, async (c) => c.json(await finishMove(c.var.deps, currentPrincipal(c)), 200));
}
