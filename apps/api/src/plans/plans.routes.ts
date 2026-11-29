import { z } from "@hono/zod-openapi";
import { PLAN_KINDS } from "@marquekey/contracts/enums";
import { LICENSE_TERMS, LICENSING_MODELS } from "@marquekey/db/plans";
import { LOCALES } from "@marquekey/i18n";
import {
  DOCUMENT_SECONDS_MAX,
  DOCUMENT_SECONDS_MIN,
  GRACE_SECONDS_MAX,
} from "@marquekey/platform/licenses/licenses.settings";
import { currentPrincipal, requireCredential } from "../infra/authz.ts";
import type { App } from "../infra/context.ts";
import { body, defineRoute, IdParam, idSchema, json, PageQuery, page, problemResponses } from "../infra/http.ts";
import { OFFLINE_LIFE_BOUNDS, planOfflineLife } from "./plans.offline-life.ts";
import {
  copyPlanToLive,
  createPlan,
  getPlan,
  listPlans,
  type PlanInput,
  type PlanPatch,
  setPlanArchived,
  updatePlan,
} from "./plans.service.ts";

const SLUG = z
  .string()
  .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/)
  .min(2)
  .max(40);
const CODE = z.string().min(1).max(64);
const label = z.string().trim().min(1).max(100).optional();
const Labels = z.strictObject(Object.fromEntries(LOCALES.map((locale) => [locale.code, label]))).openapi("PlanLabels");
const DOCUMENT_SECONDS = z.number().int().min(DOCUMENT_SECONDS_MIN).max(DOCUMENT_SECONDS_MAX);
const GRACE_SECONDS = z.number().int().min(0).max(GRACE_SECONDS_MAX);
const CREATABLE_TERMS = ["fixed", "perpetual", "trial"] as const;
const Metadata = z.record(z.string().min(1).max(64), z.unknown());
const Features = z.array(CODE).max(256);
const Limits = z.record(CODE, z.number().int().min(0).max(Number.MAX_SAFE_INTEGER));

const Plan = z
  .object({
    id: z.string(),
    productId: z.string(),
    slug: z.string(),
    name: z.string(),
    labels: z.record(z.string(), z.string()),
    kind: z.string(),
    isSystem: z.boolean(),
    sellable: z.boolean(),
    licensingModel: z.enum(LICENSING_MODELS),
    maxActivations: z.number().int(),
    documentSeconds: z.number().int(),
    offlineDocumentSeconds: z.number().int().nullable(),
    graceSeconds: z.number().int(),
    holdsPlaceUntilExpiry: z.boolean(),
    termDefault: z.enum(LICENSE_TERMS),
    features: z.array(z.string()),
    wildcard: z.boolean(),
    limits: z.record(z.string(), z.number()),
    metadata: z.record(z.string(), z.unknown()).nullable(),
    msv: z.number().int().nullable(),
    archivedAt: z.string().nullable(),
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .openapi("Plan");

const fields = {
  name: z.string().trim().min(1).max(120),
  labels: Labels,
  sellable: z.boolean(),
  licensingModel: z.enum(LICENSING_MODELS),
  maxActivations: z.number().int().min(1),
  documentSeconds: DOCUMENT_SECONDS,
  offlineDocumentSeconds: DOCUMENT_SECONDS.nullable(),
  graceSeconds: GRACE_SECONDS,
  holdsPlaceUntilExpiry: z.boolean(),
  termDefault: z.enum(CREATABLE_TERMS),
  features: Features,
  wildcard: z.boolean(),
  limits: Limits,
  metadata: Metadata.nullable(),
};

const list = defineRoute({
  method: "get",
  path: "/v1/plans",
  operationId: "plans.list",
  policy: requireCredential,
  request: {
    query: PageQuery.extend({
      productId: idSchema().optional(),
      archived: z.enum(["include", "only"]).optional(),
    }),
  },
  responses: { 200: json(page(Plan)), ...problemResponses },
});

const create = defineRoute({
  method: "post",
  path: "/v1/plans",
  operationId: "plans.create",
  policy: requireCredential,
  request: body(
    z
      .strictObject({
        productId: idSchema(),
        slug: SLUG,
        name: fields.name,
        kind: z.enum(PLAN_KINDS).optional(),
        labels: fields.labels.optional(),
        sellable: fields.sellable.optional(),
        licensingModel: fields.licensingModel.optional(),
        maxActivations: fields.maxActivations.optional(),
        documentSeconds: fields.documentSeconds.optional(),
        offlineDocumentSeconds: fields.offlineDocumentSeconds.optional(),
        graceSeconds: fields.graceSeconds.optional(),
        holdsPlaceUntilExpiry: fields.holdsPlaceUntilExpiry.optional(),
        termDefault: fields.termDefault.optional(),
        features: fields.features.optional(),
        wildcard: fields.wildcard.optional(),
        limits: fields.limits.optional(),
        metadata: fields.metadata.optional(),
      })
      .openapi("PlanInput", { example: { productId: "prod_01J...", slug: "pro", name: "Pro", wildcard: true } }),
  ),
  responses: { 201: json(Plan), ...problemResponses },
});

const get = defineRoute({
  method: "get",
  path: "/v1/plans/{id}",
  operationId: "plans.get",
  policy: requireCredential,
  request: { params: IdParam },
  responses: { 200: json(Plan), ...problemResponses },
});

const update = defineRoute({
  method: "patch",
  path: "/v1/plans/{id}",
  operationId: "plans.update",
  policy: requireCredential,
  request: {
    params: IdParam,
    ...body(
      z
        .strictObject({
          name: fields.name.optional(),
          labels: fields.labels.optional(),
          sellable: fields.sellable.optional(),
          licensingModel: fields.licensingModel.optional(),
          maxActivations: fields.maxActivations.optional(),
          documentSeconds: fields.documentSeconds.optional(),
          offlineDocumentSeconds: fields.offlineDocumentSeconds.optional(),
          graceSeconds: fields.graceSeconds.optional(),
          holdsPlaceUntilExpiry: fields.holdsPlaceUntilExpiry.optional(),
          termDefault: fields.termDefault.optional(),
          features: fields.features.optional(),
          wildcard: fields.wildcard.optional(),
          limits: fields.limits.optional(),
          metadata: fields.metadata.optional(),
        })
        .openapi("PlanPatch"),
    ),
  },
  responses: { 200: json(Plan), ...problemResponses },
});

const archive = defineRoute({
  method: "post",
  path: "/v1/plans/{id}/archive",
  operationId: "plans.archive",
  policy: requireCredential,
  request: { params: IdParam },
  responses: { 200: json(Plan), ...problemResponses },
});

const unarchive = defineRoute({
  method: "post",
  path: "/v1/plans/{id}/unarchive",
  operationId: "plans.unarchive",
  policy: requireCredential,
  request: { params: IdParam },
  responses: { 200: json(Plan), ...problemResponses },
});

const copyToLive = defineRoute({
  method: "post",
  path: "/v1/plans/{id}/copy-to-live",
  operationId: "plans.copyToLive",
  policy: requireCredential,
  request: { params: IdParam },
  responses: { 201: json(Plan), ...problemResponses },
});

const OfflineLife = z
  .object({
    requestedSeconds: z.number().int(),
    effectiveSeconds: z.number().int(),
    boundedBy: z.enum(OFFLINE_LIFE_BOUNDS).nullable(),
    renewsCertificate: z.boolean(),
    certificateExpiresAt: z.string().nullable(),
  })
  .openapi("PlanOfflineLife");

const offlineLife = defineRoute({
  method: "get",
  path: "/v1/plans/{id}/offline-life",
  operationId: "plans.offlineLife",
  policy: requireCredential,
  request: { params: IdParam },
  responses: { 200: json(OfflineLife), ...problemResponses },
});

export function registerRoutes(app: App) {
  app.openapi(offlineLife, async (c) =>
    c.json(await planOfflineLife(c.var.deps, currentPrincipal(c), c.req.valid("param").id), 200),
  );
  app.openapi(list, async (c) => c.json(await listPlans(c.var.deps, currentPrincipal(c), c.req.valid("query")), 200));
  app.openapi(create, async (c) => {
    const { productId, ...input } = c.req.valid("json");
    return c.json(await createPlan(c.var.deps, currentPrincipal(c), productId, input as PlanInput), 201);
  });
  app.openapi(get, async (c) => c.json(await getPlan(c.var.deps, currentPrincipal(c), c.req.valid("param").id), 200));
  app.openapi(update, async (c) =>
    c.json(
      await updatePlan(c.var.deps, currentPrincipal(c), c.req.valid("param").id, c.req.valid("json") as PlanPatch),
      200,
    ),
  );
  app.openapi(archive, async (c) =>
    c.json(await setPlanArchived(c.var.deps, currentPrincipal(c), c.req.valid("param").id, true), 200),
  );
  app.openapi(unarchive, async (c) =>
    c.json(await setPlanArchived(c.var.deps, currentPrincipal(c), c.req.valid("param").id, false), 200),
  );
  app.openapi(copyToLive, async (c) =>
    c.json(await copyPlanToLive(c.var.deps, currentPrincipal(c), c.req.valid("param").id), 201),
  );
}
