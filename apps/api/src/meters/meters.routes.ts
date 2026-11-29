import { z } from "@hono/zod-openapi";
import { limitKeySchema } from "@marquekey/contracts/primitives";
import { METER_STATUSES } from "@marquekey/db/meters";
import { defineMessage, LOCALES } from "@marquekey/i18n";
import { currentPrincipal, requireCredential } from "../infra/authz.ts";
import type { App } from "../infra/context.ts";
import { body, defineRoute, IdParam, idSchema, json, PageQuery, page, problemResponses } from "../infra/http.ts";
import { archiveMeter, createMeter, getMeter, listMeters, seenKeys, updateMeter } from "./meters.service.ts";

const AMOUNT = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const QUANTITY = z.number().int().min(0).max(2_147_483_647);
const Text = z.string().trim().min(1).max(80);
const Labels = z
  .strictObject(Object.fromEntries(LOCALES.map((locale) => [locale.code, Text.optional()])))
  .openapi("MeterLabels");

const Meter = z
  .object({
    id: z.string(),
    productId: z.string(),
    key: z.string(),
    labels: z.record(z.string(), z.string()),
    unitLabels: z.record(z.string(), z.string()),
    billingMode: z.enum(["true_up"]),
    includedDefault: z.number().int().nullable(),
    unitAmount: z.number().int().nullable(),
    minQuantity: z.number().int(),
    maxQuantity: z.number().int().nullable(),
    adjustNextPeriod: z.boolean(),
    billFinalPeriod: z.boolean(),
    holdOnDispute: z.boolean(),
    floorFromLimit: z.boolean(),
    status: z.enum(METER_STATUSES),
    plansLimiting: z.number().int(),
    createdAt: z.string(),
    archivedAt: z.string().nullable(),
  })
  .openapi("Meter");

const Terms = {
  labels: Labels.optional(),
  unitLabels: Labels.optional(),
  includedDefault: QUANTITY.nullable().optional(),
  unitAmount: AMOUNT.nullable().optional(),
  minQuantity: QUANTITY.optional(),
  maxQuantity: QUANTITY.nullable().optional(),
  adjustNextPeriod: z.boolean().optional(),
  billFinalPeriod: z.boolean().optional(),
  holdOnDispute: z.boolean().optional(),
  floorFromLimit: z.boolean().optional(),
};

const list = defineRoute({
  method: "get",
  path: "/v1/meters",
  operationId: "meters.list",
  policy: requireCredential,
  request: {
    query: PageQuery.extend({
      productId: idSchema().optional(),
      status: z.enum([...METER_STATUSES, "all"]).optional(),
    }),
  },
  responses: { 200: json(page(Meter)), ...problemResponses },
});

const create = defineRoute({
  method: "post",
  path: "/v1/meters",
  operationId: "meters.create",
  policy: requireCredential,
  request: body(
    z
      .strictObject({ productId: idSchema(), key: limitKeySchema, ...Terms })
      .openapi("MeterInput", { example: { productId: "prod_01J...", key: "seats", labels: { en: "Seats" } } }),
  ),
  responses: { 201: json(Meter), ...problemResponses },
});

const seen = defineRoute({
  method: "get",
  path: "/v1/meter-keys",
  operationId: "meters.keys",
  policy: requireCredential,
  request: {
    query: z.object({
      productId: idSchema(),
      days: z.coerce.number().int().min(1).max(90).default(30),
      limit: z.coerce.number().int().min(1).max(200).default(50),
    }),
  },
  responses: { 200: json(z.object({ keys: z.array(z.string()) }).openapi("MeterKeys")), ...problemResponses },
});

const get = defineRoute({
  method: "get",
  path: "/v1/meters/{id}",
  operationId: "meters.get",
  policy: requireCredential,
  request: { params: IdParam },
  responses: { 200: json(Meter), ...problemResponses },
});

const update = defineRoute({
  method: "patch",
  path: "/v1/meters/{id}",
  operationId: "meters.update",
  policy: requireCredential,
  request: {
    params: IdParam,
    ...body(
      z
        .strictObject(Terms)
        .refine(
          (value) => Object.values(value).some((field) => field !== undefined),
          defineMessage("nothing to update").id,
        )
        .openapi("MeterPatch", { example: { includedDefault: 10 } }),
    ),
  },
  responses: { 200: json(Meter), ...problemResponses },
});

const archive = defineRoute({
  method: "post",
  path: "/v1/meters/{id}/archive",
  operationId: "meters.archive",
  policy: requireCredential,
  request: { params: IdParam, query: z.object({ force: z.enum(["", "true", "false"]).optional() }) },
  responses: { 200: json(Meter), ...problemResponses },
});

export function registerRoutes(app: App) {
  app.openapi(list, async (c) => c.json(await listMeters(c.var.deps, currentPrincipal(c), c.req.valid("query")), 200));
  app.openapi(create, async (c) => {
    const { productId, ...input } = c.req.valid("json");
    return c.json(await createMeter(c.var.deps, currentPrincipal(c), productId, input), 201);
  });
  app.openapi(seen, async (c) => {
    const { productId, ...window } = c.req.valid("query");
    return c.json(await seenKeys(c.var.deps, currentPrincipal(c), productId, window), 200);
  });
  app.openapi(get, async (c) => c.json(await getMeter(c.var.deps, currentPrincipal(c), c.req.valid("param").id), 200));
  app.openapi(update, async (c) =>
    c.json(await updateMeter(c.var.deps, currentPrincipal(c), c.req.valid("param").id, c.req.valid("json")), 200),
  );
  app.openapi(archive, async (c) => {
    const force = c.req.valid("query").force;
    return c.json(
      await archiveMeter(
        c.var.deps,
        currentPrincipal(c),
        c.req.valid("param").id,
        force !== undefined && force !== "false",
      ),
      200,
    );
  });
}
