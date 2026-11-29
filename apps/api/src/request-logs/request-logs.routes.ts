import { z } from "@hono/zod-openapi";
import { CREDENTIAL_KINDS } from "@marquekey/contracts/primitives";
import {
  requestLogDetailSchema,
  requestLogSummarySchema,
  STATUS_CLASSES,
} from "@marquekey/platform/request-logs/request-logs.contract";
import { currentPrincipal, requireCredential } from "../infra/authz.ts";
import type { App } from "../infra/context.ts";
import { defineRoute, IdParam, idSchema, json, PageQuery, page, problemResponses } from "../infra/http.ts";
import { getRequestLog, listRequestLogs, requestLogsRetention } from "./request-logs.service.ts";

const RequestLogSummary = requestLogSummarySchema.openapi("RequestLogSummary");
const RequestLogDetail = requestLogDetailSchema.openapi("RequestLogDetail");

const Filters = PageQuery.extend({
  status: z.coerce.number().int().min(100).max(599).optional(),
  statusClass: z.enum(STATUS_CLASSES).optional(),
  route: z.string().min(1).max(200).optional(),
  credentialKind: z.enum(CREDENTIAL_KINDS).optional(),
  credentialId: z.string().min(1).max(64).optional(),
  licenseId: z.string().min(1).max(64).optional(),
  instanceJkt: z.string().min(1).max(128).optional(),
  requestId: idSchema().optional(),
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
});

const list = defineRoute({
  method: "get",
  path: "/v1/dev/request-logs",
  operationId: "requestLogs.list",
  policy: requireCredential,
  request: { query: Filters },
  responses: { 200: json(page(RequestLogSummary)), ...problemResponses },
});

const get = defineRoute({
  method: "get",
  path: "/v1/dev/request-logs/{id}",
  operationId: "requestLogs.get",
  policy: requireCredential,
  request: { params: IdParam },
  responses: { 200: json(RequestLogDetail), ...problemResponses },
});

const retention = defineRoute({
  method: "get",
  path: "/v1/dev/request-logs-retention",
  operationId: "requestLogs.retention",
  policy: requireCredential,
  responses: {
    200: json(z.object({ retentionDays: z.number().int() }).openapi("RequestLogsRetention")),
    ...problemResponses,
  },
});

export function registerRoutes(app: App) {
  app.openapi(list, async (c) => {
    const { cursor, limit, ...filters } = c.req.valid("query");
    return c.json(await listRequestLogs(c.var.deps, currentPrincipal(c), c.var.authz, { cursor, limit }, filters), 200);
  });
  app.openapi(retention, async (c) => c.json(await requestLogsRetention(c.var.deps, currentPrincipal(c)), 200));
  app.openapi(get, async (c) =>
    c.json(await getRequestLog(c.var.deps, currentPrincipal(c), c.var.authz, c.req.valid("param").id), 200),
  );
}
