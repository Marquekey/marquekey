import { z } from "@hono/zod-openapi";
import { LIVE_OR_TEST_MODES } from "@marquekey/contracts/primitives";
import { PRODUCT_HOST_SOURCES } from "@marquekey/db/product-hosts";
import { currentPrincipal, requireCredential } from "../infra/authz.ts";
import type { App } from "../infra/context.ts";
import { HostCertificate } from "../infra/host-certificates.ts";
import { body, defineRoute, idSchema, json, PageQuery, page, problemResponses, StatusResponse } from "../infra/http.ts";
import { checkHost, createHost, deleteHost, listHosts } from "./product-hosts.service.ts";

const ProductParam = z.object({ id: idSchema() });
const HostParam = z.object({ id: idSchema() });

const Host = z
  .object({
    id: z.string(),
    host: z.string(),
    mode: z.enum(LIVE_OR_TEST_MODES).nullable(),
    source: z.enum(PRODUCT_HOST_SOURCES),
    status: z.enum(["pending", "verified", "alias"]),
    verificationRecord: z.object({ type: z.literal("TXT"), name: z.string(), value: z.string() }).nullable(),
    verifiedAt: z.string().nullable(),
    lastCheckedAt: z.string().nullable(),
    aliasUntil: z.string().nullable(),
    createdAt: z.string(),
    certificate: HostCertificate,
  })
  .openapi("ProductHost");

const list = defineRoute({
  method: "get",
  path: "/v1/products/{id}/hosts",
  operationId: "productHosts.list",
  policy: requireCredential,
  request: { params: ProductParam, query: PageQuery },
  responses: { 200: json(page(Host)), ...problemResponses },
});

const create = defineRoute({
  method: "post",
  path: "/v1/products/{id}/hosts",
  operationId: "productHosts.create",
  policy: requireCredential,
  request: {
    params: ProductParam,
    ...body(
      z
        .strictObject({
          host: z.string().min(1).max(253),
          mode: z.enum(LIVE_OR_TEST_MODES).nullable().optional(),
          isExternal: z.boolean().optional(),
        })
        .openapi("ProductHostInput", { example: { host: "licenses.marquekey.com" } }),
    ),
  },
  responses: { 201: json(Host), ...problemResponses },
});

const check = defineRoute({
  method: "post",
  path: "/v1/product-hosts/{id}/check",
  operationId: "productHosts.check",
  policy: requireCredential,
  request: { params: HostParam },
  responses: {
    200: json(
      z
        .object({ host: Host, check: z.object({ verified: z.boolean(), reason: z.string().nullable() }) })
        .openapi("ProductHostCheck"),
    ),
    ...problemResponses,
  },
});

const remove = defineRoute({
  method: "delete",
  path: "/v1/product-hosts/{id}",
  operationId: "productHosts.delete",
  policy: requireCredential,
  request: { params: HostParam, query: z.object({ keepAlias: z.enum(["true", "false"]).optional() }) },
  responses: { 200: json(StatusResponse), ...problemResponses },
});

export function registerRoutes(app: App) {
  app.openapi(list, async (c) =>
    c.json(await listHosts(c.var.deps, currentPrincipal(c), c.req.valid("param").id, c.req.valid("query")), 200),
  );
  app.openapi(create, async (c) =>
    c.json(await createHost(c.var.deps, currentPrincipal(c), c.req.valid("param").id, c.req.valid("json")), 201),
  );
  app.openapi(check, async (c) =>
    c.json(await checkHost(c.var.deps, currentPrincipal(c), c.req.valid("param").id), 200),
  );
  app.openapi(remove, async (c) =>
    c.json(
      await deleteHost(
        c.var.deps,
        currentPrincipal(c),
        c.req.valid("param").id,
        c.req.valid("query").keepAlias === "true",
      ),
      200,
    ),
  );
}
