import { z } from "@hono/zod-openapi";
import { currentPrincipal, requireCredential } from "../infra/authz.ts";
import type { App } from "../infra/context.ts";
import { body, defineRoute, idSchema, json, PageQuery, page, problemResponses } from "../infra/http.ts";
import { CatalogFile, ITEM_CODE, Labels, SchemaDocument } from "./catalog.contract.ts";
import { createFeature, listFeatures, setFeatureArchived, updateFeature } from "./catalog.features.ts";
import { exportCatalog, importCatalog } from "./catalog.import.ts";
import { createLimit, listLimits, setLimitArchived, updateLimit } from "./catalog.limits.ts";
import { createMetadataSchema, listMetadataSchemas } from "./catalog.schemas.ts";

const ProductParam = z.object({ id: idSchema() });
const ItemParam = z.object({ id: idSchema() });
const ArchivedQuery = PageQuery.extend({ archived: z.enum(["include"]).optional() });

const Feature = z
  .object({
    id: z.string(),
    code: z.string(),
    labels: Labels,
    sellable: z.boolean(),
    archivedAt: z.string().nullable(),
  })
  .openapi("Feature");

const Limit = z
  .object({
    id: z.string(),
    code: z.string(),
    featureCode: z.string().nullable(),
    unit: z.string().nullable(),
    labels: Labels,
    archivedAt: z.string().nullable(),
  })
  .openapi("Limit");

const MetadataSchema = z
  .object({
    version: z.number().int(),
    schema: z.unknown(),
    suggestions: z.array(z.object({ field: z.string(), as: z.enum(["feature", "limit"]) })),
    createdAt: z.string(),
  })
  .openapi("MetadataSchema");

const FeatureInput = z
  .strictObject({ code: ITEM_CODE, labels: Labels.optional(), sellable: z.boolean().optional() })
  .openapi("FeatureInput", { example: { code: "sso", labels: { en: "Single sign-on" } } });

const LimitInput = z
  .strictObject({
    code: ITEM_CODE,
    featureCode: ITEM_CODE.nullable().optional(),
    unit: z.string().trim().min(1).max(32).nullable().optional(),
    labels: Labels.optional(),
  })
  .openapi("LimitInput", { example: { code: "seats", unit: "seats" } });

const Tally = z.object({
  created: z.number().int(),
  updated: z.number().int(),
  archived: z.number().int(),
  unarchived: z.number().int(),
  unchanged: z.number().int(),
});

const featuresList = defineRoute({
  method: "get",
  path: "/v1/products/{id}/features",
  operationId: "features.list",
  policy: requireCredential,
  request: { params: ProductParam, query: ArchivedQuery },
  responses: { 200: json(page(Feature)), ...problemResponses },
});

const featuresCreate = defineRoute({
  method: "post",
  path: "/v1/products/{id}/features",
  operationId: "features.create",
  policy: requireCredential,
  request: { params: ProductParam, ...body(FeatureInput) },
  responses: { 201: json(Feature), ...problemResponses },
});

const featuresUpdate = defineRoute({
  method: "patch",
  path: "/v1/features/{id}",
  operationId: "features.update",
  policy: requireCredential,
  request: {
    params: ItemParam,
    ...body(z.strictObject({ labels: Labels.optional(), sellable: z.boolean().optional() }).openapi("FeaturePatch")),
  },
  responses: { 200: json(Feature), ...problemResponses },
});

const featuresArchive = defineRoute({
  method: "post",
  path: "/v1/features/{id}/archive",
  operationId: "features.archive",
  policy: requireCredential,
  request: { params: ItemParam },
  responses: { 200: json(Feature), ...problemResponses },
});

const featuresUnarchive = defineRoute({
  method: "post",
  path: "/v1/features/{id}/unarchive",
  operationId: "features.unarchive",
  policy: requireCredential,
  request: { params: ItemParam },
  responses: { 200: json(Feature), ...problemResponses },
});

const limitsList = defineRoute({
  method: "get",
  path: "/v1/products/{id}/limits",
  operationId: "limits.list",
  policy: requireCredential,
  request: { params: ProductParam, query: ArchivedQuery },
  responses: { 200: json(page(Limit)), ...problemResponses },
});

const limitsCreate = defineRoute({
  method: "post",
  path: "/v1/products/{id}/limits",
  operationId: "limits.create",
  policy: requireCredential,
  request: { params: ProductParam, ...body(LimitInput) },
  responses: { 201: json(Limit), ...problemResponses },
});

const limitsUpdate = defineRoute({
  method: "patch",
  path: "/v1/limits/{id}",
  operationId: "limits.update",
  policy: requireCredential,
  request: {
    params: ItemParam,
    ...body(
      z
        .strictObject({ unit: z.string().trim().min(1).max(32).nullable().optional(), labels: Labels.optional() })
        .openapi("LimitPatch"),
    ),
  },
  responses: { 200: json(Limit), ...problemResponses },
});

const limitsArchive = defineRoute({
  method: "post",
  path: "/v1/limits/{id}/archive",
  operationId: "limits.archive",
  policy: requireCredential,
  request: { params: ItemParam },
  responses: { 200: json(Limit), ...problemResponses },
});

const limitsUnarchive = defineRoute({
  method: "post",
  path: "/v1/limits/{id}/unarchive",
  operationId: "limits.unarchive",
  policy: requireCredential,
  request: { params: ItemParam },
  responses: { 200: json(Limit), ...problemResponses },
});

const schemasList = defineRoute({
  method: "get",
  path: "/v1/products/{id}/metadata-schemas",
  operationId: "metadataSchemas.list",
  policy: requireCredential,
  request: { params: ProductParam, query: PageQuery },
  responses: { 200: json(page(MetadataSchema)), ...problemResponses },
});

const schemasCreate = defineRoute({
  method: "post",
  path: "/v1/products/{id}/metadata-schemas",
  operationId: "metadataSchemas.create",
  policy: requireCredential,
  request: {
    params: ProductParam,
    ...body(
      z
        .strictObject({ schema: SchemaDocument })
        .openapi("MetadataSchemaInput", { example: { schema: { type: "object", properties: {} } } }),
    ),
  },
  responses: { 201: json(MetadataSchema), ...problemResponses },
});

const catalogExport = defineRoute({
  method: "get",
  path: "/v1/products/{id}/catalog",
  operationId: "catalog.export",
  policy: requireCredential,
  request: { params: ProductParam },
  responses: {
    200: json(
      z
        .object({
          v: z.number().int(),
          product: z.string(),
          features: z.array(
            z.object({ code: z.string(), labels: Labels, sellable: z.boolean(), archived: z.boolean() }),
          ),
          limits: z.array(
            z.object({
              code: z.string(),
              featureCode: z.string().nullable(),
              unit: z.string().nullable(),
              labels: Labels,
              archived: z.boolean(),
            }),
          ),
          metadataSchema: SchemaDocument.nullable(),
          msv: z.number().int().nullable(),
        })
        .openapi("CatalogExport"),
    ),
    ...problemResponses,
  },
});

const catalogImport = defineRoute({
  method: "put",
  path: "/v1/products/{id}/catalog",
  operationId: "catalog.import",
  policy: requireCredential,
  request: {
    params: ProductParam,
    query: z.object({ prune: z.enum(["true", "false"]).optional() }),
    ...body(CatalogFile),
  },
  responses: {
    200: json(
      z
        .object({
          features: Tally,
          limits: Tally,
          metadataSchema: z.enum(["created", "unchanged", "absent"]),
        })
        .openapi("CatalogImportResult"),
    ),
    ...problemResponses,
  },
});

export function registerRoutes(app: App) {
  app.openapi(featuresList, async (c) =>
    c.json(await listFeatures(c.var.deps, currentPrincipal(c), c.req.valid("param").id, c.req.valid("query")), 200),
  );
  app.openapi(featuresCreate, async (c) =>
    c.json(await createFeature(c.var.deps, currentPrincipal(c), c.req.valid("param").id, c.req.valid("json")), 201),
  );
  app.openapi(featuresUpdate, async (c) => {
    return c.json(
      await updateFeature(c.var.deps, currentPrincipal(c), c.req.valid("param").id, c.req.valid("json")),
      200,
    );
  });
  app.openapi(featuresArchive, async (c) => {
    return c.json(await setFeatureArchived(c.var.deps, currentPrincipal(c), c.req.valid("param").id, true), 200);
  });
  app.openapi(featuresUnarchive, async (c) => {
    return c.json(await setFeatureArchived(c.var.deps, currentPrincipal(c), c.req.valid("param").id, false), 200);
  });
  app.openapi(limitsList, async (c) =>
    c.json(await listLimits(c.var.deps, currentPrincipal(c), c.req.valid("param").id, c.req.valid("query")), 200),
  );
  app.openapi(limitsCreate, async (c) =>
    c.json(await createLimit(c.var.deps, currentPrincipal(c), c.req.valid("param").id, c.req.valid("json")), 201),
  );
  app.openapi(limitsUpdate, async (c) => {
    return c.json(
      await updateLimit(c.var.deps, currentPrincipal(c), c.req.valid("param").id, c.req.valid("json")),
      200,
    );
  });
  app.openapi(limitsArchive, async (c) => {
    return c.json(await setLimitArchived(c.var.deps, currentPrincipal(c), c.req.valid("param").id, true), 200);
  });
  app.openapi(limitsUnarchive, async (c) => {
    return c.json(await setLimitArchived(c.var.deps, currentPrincipal(c), c.req.valid("param").id, false), 200);
  });
  app.openapi(schemasList, async (c) =>
    c.json(
      await listMetadataSchemas(c.var.deps, currentPrincipal(c), c.req.valid("param").id, c.req.valid("query")),
      200,
    ),
  );
  app.openapi(schemasCreate, async (c) =>
    c.json(
      await createMetadataSchema(c.var.deps, currentPrincipal(c), c.req.valid("param").id, c.req.valid("json").schema),
      201,
    ),
  );
  app.openapi(catalogExport, async (c) =>
    c.json(await exportCatalog(c.var.deps, currentPrincipal(c), c.req.valid("param").id), 200),
  );
  app.openapi(catalogImport, async (c) =>
    c.json(
      await importCatalog(
        c.var.deps,
        currentPrincipal(c),
        c.req.valid("param").id,
        c.req.valid("json"),
        c.req.valid("query").prune === "true",
      ),
      200,
    ),
  );
}
