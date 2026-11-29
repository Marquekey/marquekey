import { z } from "@hono/zod-openapi";
import { INTERVALS } from "@marquekey/db/store-settings";
import { LOCALES } from "@marquekey/i18n";
import { currentPrincipal, requireCredential } from "../infra/authz.ts";
import type { App } from "../infra/context.ts";
import { body, defineRoute, IdParam, idSchema, json, PageQuery, page, problemResponses } from "../infra/http.ts";
import {
  createStorePlan,
  deleteStorePlan,
  getStorePlan,
  getStoreTerms,
  HIDDEN_REASONS,
  listStorePlans,
  putStoreTerms,
  type StorePlanInput,
  type StorePlanPatch,
  updateStorePlan,
} from "./store-plans.service.ts";

const KEY = z.string().min(1).max(64);
const INSTANCES = z.number().int().min(1).max(2_147_483_647);
const name = z.string().trim().min(1).max(120);
const description = z.string().trim().min(1).max(1_000);
const NameLabels = z
  .strictObject({
    en: name,
    ...Object.fromEntries(
      LOCALES.filter((locale) => locale.code !== "en").map((locale) => [locale.code, name.optional()]),
    ),
  })
  .openapi("StorePlanNameLabels");
const DescriptionLabels = z
  .strictObject(Object.fromEntries(LOCALES.map((locale) => [locale.code, description.optional()])))
  .openapi("StorePlanDescriptionLabels");
const Features = z.array(KEY).min(1).max(256);

const StorePlan = z
  .object({
    id: z.string(),
    productId: z.string(),
    planId: z.string(),
    nameLabels: z.record(z.string(), z.string()),
    descriptionLabels: z.record(z.string(), z.string()),
    features: z.array(z.string()).nullable(),
    defaultInterval: z.enum(INTERVALS).nullable(),
    defaultInstances: z.number().int(),
    isPublished: z.boolean(),
    sortOrder: z.number().int(),
    contactSalesOnly: z.boolean(),
    isShownInStore: z.boolean(),
    hiddenReason: z.enum(HIDDEN_REASONS).nullable(),
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .openapi("StorePlan");

const StoreTerms = z
  .object({
    planId: z.string(),
    allowsOffline: z.boolean(),
    offlineMinInterval: z.enum(INTERVALS).nullable(),
    includedSupportLevel: z.string().nullable(),
    perpetualIncludedInstances: z.number().int().nullable(),
  })
  .openapi("PlanStoreTerms");

const fields = {
  nameLabels: NameLabels,
  descriptionLabels: DescriptionLabels,
  features: Features.nullable(),
  defaultInterval: z.enum(INTERVALS).nullable(),
  defaultInstances: INSTANCES,
  isPublished: z.boolean(),
  sortOrder: z.number().int().min(-1_000_000).max(1_000_000),
  contactSalesOnly: z.boolean(),
};

const list = defineRoute({
  method: "get",
  path: "/v1/store-plans",
  operationId: "storePlans.list",
  policy: requireCredential,
  request: { query: PageQuery.extend({ productId: idSchema().optional() }) },
  responses: { 200: json(page(StorePlan)), ...problemResponses },
});

const create = defineRoute({
  method: "post",
  path: "/v1/store-plans",
  operationId: "storePlans.create",
  policy: requireCredential,
  request: body(
    z
      .strictObject({
        productId: idSchema(),
        planId: idSchema(),
        nameLabels: fields.nameLabels,
        descriptionLabels: fields.descriptionLabels.optional(),
        features: fields.features.optional(),
        defaultInterval: fields.defaultInterval.optional(),
        defaultInstances: fields.defaultInstances.optional(),
        isPublished: fields.isPublished.optional(),
        sortOrder: fields.sortOrder.optional(),
        contactSalesOnly: fields.contactSalesOnly.optional(),
      })
      .openapi("StorePlanInput", {
        example: { productId: "prod_01J...", planId: "plan_01J...", nameLabels: { en: "Pro" }, isPublished: true },
      }),
  ),
  responses: { 201: json(StorePlan), ...problemResponses },
});

const get = defineRoute({
  method: "get",
  path: "/v1/store-plans/{id}",
  operationId: "storePlans.get",
  policy: requireCredential,
  request: { params: IdParam },
  responses: { 200: json(StorePlan), ...problemResponses },
});

const update = defineRoute({
  method: "patch",
  path: "/v1/store-plans/{id}",
  operationId: "storePlans.update",
  policy: requireCredential,
  request: {
    params: IdParam,
    ...body(
      z
        .strictObject({
          nameLabels: fields.nameLabels.optional(),
          descriptionLabels: fields.descriptionLabels.optional(),
          features: fields.features.optional(),
          defaultInterval: fields.defaultInterval.optional(),
          defaultInstances: fields.defaultInstances.optional(),
          isPublished: fields.isPublished.optional(),
          sortOrder: fields.sortOrder.optional(),
          contactSalesOnly: fields.contactSalesOnly.optional(),
        })
        .openapi("StorePlanPatch"),
    ),
  },
  responses: { 200: json(StorePlan), ...problemResponses },
});

const remove = defineRoute({
  method: "delete",
  path: "/v1/store-plans/{id}",
  operationId: "storePlans.delete",
  policy: requireCredential,
  request: { params: IdParam },
  responses: { 204: { description: "Deleted" }, ...problemResponses },
});

const termsParam = z.object({ planId: idSchema() });

const getTerms = defineRoute({
  method: "get",
  path: "/v1/plans/{planId}/store-terms",
  operationId: "storeTerms.get",
  policy: requireCredential,
  request: { params: termsParam },
  responses: { 200: json(StoreTerms), ...problemResponses },
});

const putTerms = defineRoute({
  method: "put",
  path: "/v1/plans/{planId}/store-terms",
  operationId: "storeTerms.put",
  policy: requireCredential,
  request: {
    params: termsParam,
    ...body(
      z
        .strictObject({
          allowsOffline: z.boolean(),
          offlineMinInterval: z.enum(INTERVALS).nullable(),
          includedSupportLevel: z
            .string()
            .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/)
            .min(2)
            .max(40)
            .nullable(),
          perpetualIncludedInstances: INSTANCES.nullable(),
        })
        .openapi("PlanStoreTermsInput", {
          example: {
            allowsOffline: false,
            offlineMinInterval: null,
            includedSupportLevel: null,
            perpetualIncludedInstances: null,
          },
        }),
    ),
  },
  responses: { 200: json(StoreTerms), ...problemResponses },
});

export function registerRoutes(app: App) {
  app.openapi(list, async (c) =>
    c.json(await listStorePlans(c.var.deps, currentPrincipal(c), c.req.valid("query")), 200),
  );
  app.openapi(create, async (c) => {
    const { productId, ...input } = c.req.valid("json");
    return c.json(await createStorePlan(c.var.deps, currentPrincipal(c), productId, input as StorePlanInput), 201);
  });
  app.openapi(get, async (c) =>
    c.json(await getStorePlan(c.var.deps, currentPrincipal(c), c.req.valid("param").id), 200),
  );
  app.openapi(update, async (c) =>
    c.json(
      await updateStorePlan(
        c.var.deps,
        currentPrincipal(c),
        c.req.valid("param").id,
        c.req.valid("json") as StorePlanPatch,
      ),
      200,
    ),
  );
  app.openapi(remove, async (c) => {
    await deleteStorePlan(c.var.deps, currentPrincipal(c), c.req.valid("param").id);
    return c.body(null, 204);
  });
  app.openapi(getTerms, async (c) =>
    c.json(await getStoreTerms(c.var.deps, currentPrincipal(c), c.req.valid("param").planId), 200),
  );
  app.openapi(putTerms, async (c) =>
    c.json(await putStoreTerms(c.var.deps, currentPrincipal(c), c.req.valid("param").planId, c.req.valid("json")), 200),
  );
}
