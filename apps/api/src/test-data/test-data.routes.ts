import { z } from "@hono/zod-openapi";
import { TEST_DATA_PURGE_STATUSES } from "@marquekey/db/test-data";
import { currentPrincipal, requireCookieSession, requireCredential } from "../infra/authz.ts";
import type { App } from "../infra/context.ts";
import { defineRoute, IdParam, idSchema, json, problemResponses } from "../infra/http.ts";
import { getPurge, requestPurge } from "./test-data.service.ts";

const Purge = z
  .object({
    id: z.string(),
    productId: z.string().nullable(),
    mode: z.string(),
    status: z.enum(TEST_DATA_PURGE_STATUSES),
    deleted: z.record(z.string(), z.number().int()),
    createdAt: z.string(),
    finishedAt: z.string().nullable(),
  })
  .openapi("TestDataPurge");

const purge = defineRoute({
  method: "delete",
  path: "/v1/test-data",
  operationId: "testData.purge",
  policy: requireCookieSession,
  request: {
    query: z.object({ product: idSchema().optional(), confirm: z.string().max(100).optional() }),
  },
  responses: { 202: json(Purge, "Accepted"), ...problemResponses },
});

const get = defineRoute({
  method: "get",
  path: "/v1/test-data/{id}",
  operationId: "testData.get",
  policy: requireCredential,
  request: { params: IdParam },
  responses: { 200: json(Purge), ...problemResponses },
});

export function registerRoutes(app: App) {
  app.openapi(purge, async (c) =>
    c.json(await requestPurge(c.var.deps, currentPrincipal(c), c.req.valid("query")), 202),
  );
  app.openapi(get, async (c) => c.json(await getPurge(c.var.deps, currentPrincipal(c), c.req.valid("param").id), 200));
}
