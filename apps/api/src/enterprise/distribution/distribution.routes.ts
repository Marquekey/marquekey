import { z } from "@hono/zod-openapi";
import { currentPrincipal, requireCookieSession, requireCredential } from "../../infra/authz.ts";
import type { App } from "../../infra/context.ts";
import { body, defineRoute, IdParam, idSchema, json, PageQuery, page, problemResponses } from "../../infra/http.ts";
import { createBrandSchema, listBrandSchemas } from "./distribution.brand-schemas.ts";
import {
  createDistributionBrand,
  getDistributionBrand,
  listBrandVersions,
  listDistributionBrands,
  restoreDistributionBrand,
  updateDistributionBrand,
} from "./distribution.brands.ts";
import { createDistributionIssuer, listDistributionIssuers, revokeDistributionIssuer } from "./distribution.issuers.ts";
import {
  BrandCreate,
  BrandPatch,
  BrandRestoreParams,
  BrandSign,
  BrandVersions,
  BundleQuery,
  DistributionBrand,
  DistributionIssuer,
  DistributionSchema,
  IssuerCreate,
  KidParam,
  ProductQuery,
  SchemaCreate,
  SignedBrand,
  VersionWindow,
} from "./distribution.schemas.ts";
import { downloadBrandBundle, signDistributionBrand } from "./distribution.sign.ts";

const listIssuers = defineRoute({
  method: "get",
  path: "/v1/distribution/issuers",
  operationId: "distribution.listIssuers",
  policy: requireCredential,
  capability: "resellers.brands",
  whenLocked: "open",
  request: { query: ProductQuery },
  responses: { 200: json(z.object({ data: z.array(DistributionIssuer) })), ...problemResponses },
});

const createIssuer = defineRoute({
  method: "post",
  path: "/v1/distribution/issuers",
  operationId: "distribution.createIssuer",
  policy: requireCookieSession,
  capability: "resellers.brands",
  request: { ...body(IssuerCreate) },
  responses: { 201: json(DistributionIssuer), ...problemResponses },
});

const revokeIssuer = defineRoute({
  method: "post",
  path: "/v1/distribution/issuers/{kid}/revoke",
  operationId: "distribution.revokeIssuer",
  policy: requireCookieSession,
  capability: "resellers.brands",
  whenLocked: "open",
  request: { params: KidParam },
  responses: {
    200: json(DistributionIssuer.extend({ revocationSeq: z.number().int().nullable() })),
    ...problemResponses,
  },
});

const createKmsIssuer = defineRoute({
  method: "post",
  path: "/v1/kms-keys/{id}/distribution-issuer",
  operationId: "kmsKeys.createDistributionIssuer",
  summary: "Create the distribution issuer of a product on this key",
  policy: requireCookieSession,
  capability: "trust.kms",
  request: {
    params: IdParam,
    ...body(
      z
        .strictObject({ productId: idSchema() })
        .openapi("KmsDistributionIssuer", { example: { productId: "prod_01JB7P9K2AQ3XWZ4Y5V6T7S8R9" } }),
    ),
  },
  responses: { 201: json(DistributionIssuer), ...problemResponses },
});

const listSchemas = defineRoute({
  method: "get",
  path: "/v1/distribution/schemas",
  operationId: "distribution.listSchemas",
  policy: requireCredential,
  capability: "resellers.brands",
  whenLocked: "open",
  request: { query: ProductQuery.extend(VersionWindow.shape) },
  responses: {
    200: json(z.object({ data: z.array(DistributionSchema), nextBefore: z.number().int().nullable() })),
    ...problemResponses,
  },
});

const createSchema = defineRoute({
  method: "post",
  path: "/v1/distribution/schemas",
  operationId: "distribution.createSchema",
  policy: requireCredential,
  capability: "resellers.brands",
  request: { ...body(SchemaCreate) },
  responses: { 201: json(DistributionSchema), ...problemResponses },
});

const listBrands = defineRoute({
  method: "get",
  path: "/v1/distribution/brands",
  operationId: "distribution.listBrands",
  policy: requireCredential,
  capability: "resellers.brands",
  whenLocked: "open",
  request: { query: PageQuery.extend({ productId: idSchema().optional() }) },
  responses: { 200: json(page(DistributionBrand)), ...problemResponses },
});

const getBrand = defineRoute({
  method: "get",
  path: "/v1/distribution/brands/{id}",
  operationId: "distribution.getBrand",
  policy: requireCredential,
  capability: "resellers.brands",
  whenLocked: "open",
  request: { params: IdParam },
  responses: { 200: json(DistributionBrand), ...problemResponses },
});

const listVersions = defineRoute({
  method: "get",
  path: "/v1/distribution/brands/{id}/versions",
  operationId: "distribution.listBrandVersions",
  policy: requireCredential,
  capability: "resellers.brands",
  whenLocked: "open",
  request: { params: IdParam, query: VersionWindow },
  responses: { 200: json(BrandVersions), ...problemResponses },
});

const createBrand = defineRoute({
  method: "post",
  path: "/v1/distribution/brands",
  operationId: "distribution.createBrand",
  policy: requireCredential,
  capability: "resellers.brands",
  request: { ...body(BrandCreate) },
  responses: { 201: json(DistributionBrand), ...problemResponses },
});

const updateBrand = defineRoute({
  method: "patch",
  path: "/v1/distribution/brands/{id}",
  operationId: "distribution.updateBrand",
  policy: requireCredential,
  capability: "resellers.brands",
  request: { params: IdParam, ...body(BrandPatch) },
  responses: { 200: json(DistributionBrand), ...problemResponses },
});

const signBrand = defineRoute({
  method: "post",
  path: "/v1/distribution/brands/{id}/sign",
  operationId: "distribution.signBrand",
  policy: requireCredential,
  capability: "resellers.brands",
  request: { params: IdParam, ...body(BrandSign) },
  responses: { 200: json(SignedBrand), ...problemResponses },
});

const restoreBrand = defineRoute({
  method: "post",
  path: "/v1/distribution/brands/{id}/restore/{version}",
  operationId: "distribution.restoreBrand",
  policy: requireCredential,
  capability: "resellers.brands",
  request: { params: BrandRestoreParams },
  responses: { 200: json(DistributionBrand), ...problemResponses },
});

const downloadBundle = defineRoute({
  method: "get",
  path: "/v1/distribution/brands/{id}/bundle",
  operationId: "distribution.downloadBundle",
  policy: requireCredential,
  capability: "resellers.brands",
  whenLocked: "open",
  request: { params: IdParam, query: BundleQuery },
  responses: { 200: { description: "The signed bundle and its assets in a .zip file" }, ...problemResponses },
});

export function registerRoutes(app: App) {
  app.openapi(listIssuers, async (c) =>
    c.json(await listDistributionIssuers(c.var.deps, currentPrincipal(c), c.req.valid("query").productId), 200),
  );
  app.openapi(createKmsIssuer, async (c) =>
    c.json(
      await createDistributionIssuer(c.var.deps, currentPrincipal(c), {
        productId: c.req.valid("json").productId,
        kmsKeyId: c.req.valid("param").id,
      }),
      201,
    ),
  );
  app.openapi(createIssuer, async (c) =>
    c.json(await createDistributionIssuer(c.var.deps, currentPrincipal(c), c.req.valid("json")), 201),
  );
  app.openapi(revokeIssuer, async (c) =>
    c.json(await revokeDistributionIssuer(c.var.deps, currentPrincipal(c), c.req.valid("param").kid), 200),
  );
  app.openapi(listSchemas, async (c) =>
    c.json(await listBrandSchemas(c.var.deps, currentPrincipal(c), c.req.valid("query")), 200),
  );
  app.openapi(createSchema, async (c) =>
    c.json(await createBrandSchema(c.var.deps, currentPrincipal(c), c.req.valid("json")), 201),
  );
  app.openapi(listBrands, async (c) =>
    c.json(await listDistributionBrands(c.var.deps, currentPrincipal(c), c.req.valid("query")), 200),
  );
  app.openapi(getBrand, async (c) =>
    c.json(await getDistributionBrand(c.var.deps, currentPrincipal(c), c.req.valid("param").id), 200),
  );
  app.openapi(listVersions, async (c) =>
    c.json(
      await listBrandVersions(c.var.deps, currentPrincipal(c), c.req.valid("param").id, c.req.valid("query")),
      200,
    ),
  );
  app.openapi(createBrand, async (c) =>
    c.json(await createDistributionBrand(c.var.deps, currentPrincipal(c), c.req.valid("json")), 201),
  );
  app.openapi(updateBrand, async (c) =>
    c.json(
      await updateDistributionBrand(c.var.deps, currentPrincipal(c), c.req.valid("param").id, c.req.valid("json")),
      200,
    ),
  );
  app.openapi(signBrand, async (c) =>
    c.json(
      await signDistributionBrand(c.var.deps, currentPrincipal(c), c.req.valid("param").id, c.req.valid("json")),
      200,
    ),
  );
  app.openapi(restoreBrand, async (c) => {
    const { id, version } = c.req.valid("param");
    return c.json(await restoreDistributionBrand(c.var.deps, currentPrincipal(c), id, Number(version)), 200);
  });
  app.openapi(downloadBundle, async (c) => {
    const { id } = c.req.valid("param");
    const { version } = c.req.valid("query");
    const { filename, bytes } = await downloadBrandBundle(c.var.deps, currentPrincipal(c), id, version);
    return c.body(bytes, 200, {
      "content-type": "application/zip",
      "content-disposition": `attachment; filename="${filename}"`,
    });
  });
}
