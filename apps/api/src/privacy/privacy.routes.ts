import { z } from "@hono/zod-openapi";
import { currentPrincipal, requireCredential } from "../infra/authz.ts";
import type { App } from "../infra/context.ts";
import { defineRoute, IdParam, json, PageQuery, page, problemResponses, StatusResponse } from "../infra/http.ts";
import { anonymizeStoreCustomer, listStoreCustomers } from "./privacy.service.ts";

const EMAIL_FILTER_MAX = 320;

const StoreCustomer = z
  .object({
    id: z.string(),
    email: z.string(),
    name: z.string().nullable(),
    createdAt: z.string(),
    deletedAt: z.string().nullable(),
  })
  .openapi("StoreCustomer");

const list = defineRoute({
  method: "get",
  path: "/v1/store-customers",
  operationId: "storeCustomers.list",
  policy: requireCredential,
  request: { query: PageQuery.extend({ email: z.string().max(EMAIL_FILTER_MAX).optional() }) },
  responses: { 200: json(page(StoreCustomer)), ...problemResponses },
});

const remove = defineRoute({
  method: "delete",
  path: "/v1/store-customers/{id}",
  operationId: "storeCustomers.delete",
  policy: requireCredential,
  description:
    "Anonymizes the buyer account at their written request: email, name and social ids are erased, sessions and sign-in links are removed. Orders, licenses and trials stay for accounting.",
  request: { params: IdParam },
  responses: { 200: json(StatusResponse), ...problemResponses },
});

export function registerRoutes(app: App) {
  app.openapi(list, async (c) =>
    c.json(await listStoreCustomers(c.var.deps, currentPrincipal(c), c.req.valid("query")), 200),
  );
  app.openapi(remove, async (c) =>
    c.json(await anonymizeStoreCustomer(c.var.deps, currentPrincipal(c), c.req.valid("param").id), 200),
  );
}
