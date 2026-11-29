import { z } from "@hono/zod-openapi";
import { currentPrincipal, requireCredential } from "../infra/authz.ts";
import type { App } from "../infra/context.ts";
import { body, defineRoute, IdParam, json, PageQuery, page, problemResponses, StatusResponse } from "../infra/http.ts";
import { checkDomain, createDomain, deleteDomain, listDomains } from "./domains.service.ts";

const Domain = z
  .object({
    id: z.string(),
    hostname: z.string(),
    status: z.enum(["pending", "verified"]),
    verificationRecord: z.object({ type: z.literal("TXT"), name: z.string(), value: z.string() }),
    verifiedAt: z.string().nullable(),
    lastCheckedAt: z.string().nullable(),
    createdAt: z.string(),
  })
  .openapi("Domain");

const list = defineRoute({
  method: "get",
  path: "/v1/domains",
  operationId: "domains.list",
  policy: requireCredential,
  request: { query: PageQuery },
  responses: { 200: json(page(Domain)), ...problemResponses },
});

const create = defineRoute({
  method: "post",
  path: "/v1/domains",
  operationId: "domains.create",
  policy: requireCredential,
  request: body(
    z
      .strictObject({ hostname: z.string().min(1).max(253) })
      .openapi("DomainInput", { example: { hostname: "login.marquekey.com" } }),
  ),
  responses: { 201: json(Domain), ...problemResponses },
});

const check = defineRoute({
  method: "post",
  path: "/v1/domains/{id}/check",
  operationId: "domains.check",
  policy: requireCredential,
  request: { params: IdParam },
  responses: {
    200: json(
      z
        .object({ domain: Domain, check: z.object({ verified: z.boolean(), reason: z.string().nullable() }) })
        .openapi("DomainCheck"),
    ),
    ...problemResponses,
  },
});

const remove = defineRoute({
  method: "delete",
  path: "/v1/domains/{id}",
  operationId: "domains.delete",
  policy: requireCredential,
  request: { params: IdParam },
  responses: { 200: json(StatusResponse), ...problemResponses },
});

export function registerRoutes(app: App) {
  app.openapi(list, async (c) => c.json(await listDomains(c.var.deps, currentPrincipal(c), c.req.valid("query")), 200));
  app.openapi(create, async (c) =>
    c.json(await createDomain(c.var.deps, currentPrincipal(c), c.req.valid("json")), 201),
  );
  app.openapi(check, async (c) =>
    c.json(await checkDomain(c.var.deps, currentPrincipal(c), c.req.valid("param").id), 200),
  );
  app.openapi(remove, async (c) =>
    c.json(await deleteDomain(c.var.deps, currentPrincipal(c), c.req.valid("param").id), 200),
  );
}
