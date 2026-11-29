import { z } from "@hono/zod-openapi";
import { BRAND_DOMAIN_PURPOSES, BRAND_DOMAIN_SOURCES, BRAND_DOMAIN_STATUSES } from "@marquekey/db/brands";
import { currentPrincipal, requireCredential } from "../infra/authz.ts";
import type { App } from "../infra/context.ts";
import { HostCertificate } from "../infra/host-certificates.ts";
import { body, defineRoute, idSchema, json, PageQuery, page, problemResponses, StatusResponse } from "../infra/http.ts";
import { checkBrandDomain, createBrandDomain, deleteBrandDomain, listBrandDomains } from "./brand-domains.service.ts";

const BrandParam = z.object({ id: idSchema() });
const DomainParam = z.object({ id: idSchema() });

const Record = (type: "TXT" | "CNAME") => z.object({ type: z.literal(type), name: z.string(), value: z.string() });

const BrandDomain = z
  .object({
    id: z.string(),
    brandId: z.string(),
    host: z.string(),
    purpose: z.enum(BRAND_DOMAIN_PURPOSES),
    source: z.enum(BRAND_DOMAIN_SOURCES),
    status: z.enum(BRAND_DOMAIN_STATUSES),
    verificationRecord: Record("TXT").nullable(),
    routingRecord: Record("CNAME"),
    verifiedAt: z.string().nullable(),
    lastCheckedAt: z.string().nullable(),
    graceUntil: z.string().nullable(),
    createdAt: z.string(),
    certificate: HostCertificate,
  })
  .openapi("BrandDomain");

const list = defineRoute({
  method: "get",
  path: "/v1/brands/{id}/domains",
  operationId: "brandDomains.list",
  policy: requireCredential,
  request: { params: BrandParam, query: PageQuery },
  responses: { 200: json(page(BrandDomain)), ...problemResponses },
});

const create = defineRoute({
  method: "post",
  path: "/v1/brands/{id}/domains",
  operationId: "brandDomains.create",
  policy: requireCredential,
  request: {
    params: BrandParam,
    ...body(
      z
        .strictObject({ host: z.string().min(1).max(253), purpose: z.enum(BRAND_DOMAIN_PURPOSES) })
        .openapi("BrandDomainInput", { example: { host: "store.marquekey.com", purpose: "store" } }),
    ),
  },
  responses: { 201: json(BrandDomain), ...problemResponses },
});

const check = defineRoute({
  method: "post",
  path: "/v1/brand-domains/{id}/check",
  operationId: "brandDomains.check",
  policy: requireCredential,
  request: { params: DomainParam },
  responses: {
    200: json(
      z
        .object({ domain: BrandDomain, check: z.object({ verified: z.boolean(), reason: z.string().nullable() }) })
        .openapi("BrandDomainCheck"),
    ),
    ...problemResponses,
  },
});

const remove = defineRoute({
  method: "delete",
  path: "/v1/brand-domains/{id}",
  operationId: "brandDomains.delete",
  policy: requireCredential,
  request: { params: DomainParam },
  responses: { 200: json(StatusResponse), ...problemResponses },
});

export function registerRoutes(app: App) {
  app.openapi(list, async (c) =>
    c.json(await listBrandDomains(c.var.deps, currentPrincipal(c), c.req.valid("param").id, c.req.valid("query")), 200),
  );
  app.openapi(create, async (c) =>
    c.json(await createBrandDomain(c.var.deps, currentPrincipal(c), c.req.valid("param").id, c.req.valid("json")), 201),
  );
  app.openapi(check, async (c) =>
    c.json(await checkBrandDomain(c.var.deps, currentPrincipal(c), c.req.valid("param").id), 200),
  );
  app.openapi(remove, async (c) =>
    c.json(await deleteBrandDomain(c.var.deps, currentPrincipal(c), c.req.valid("param").id), 200),
  );
}
