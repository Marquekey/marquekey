import { z } from "@hono/zod-openapi";
import { PRICE_KINDS } from "@marquekey/db/store-pricing";
import { currentPrincipal, requireCredential } from "../infra/authz.ts";
import type { App } from "../infra/context.ts";
import { body, defineRoute, IdParam, idSchema, json, PageQuery, page, problemResponses } from "../infra/http.ts";
import { createPrice, getPrice, listPrices, setPriceArchived, updatePrice } from "./prices.service.ts";

const AMOUNT = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const KEY = z.string().min(1).max(64);

const Price = z
  .object({
    id: z.string(),
    productId: z.string(),
    kind: z.enum(PRICE_KINDS),
    planId: z.string().nullable(),
    featureKey: z.string().nullable(),
    monthlyAmount: z.number().int(),
    onceAmount: z.number().int().nullable(),
    archivedAt: z.string().nullable(),
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .openapi("Price");

const list = defineRoute({
  method: "get",
  path: "/v1/prices",
  operationId: "prices.list",
  policy: requireCredential,
  request: {
    query: PageQuery.extend({
      productId: idSchema().optional(),
      kind: z.enum(PRICE_KINDS).optional(),
      archived: z.enum(["include", "only"]).optional(),
    }),
  },
  responses: { 200: json(page(Price)), ...problemResponses },
});

const create = defineRoute({
  method: "post",
  path: "/v1/prices",
  operationId: "prices.create",
  policy: requireCredential,
  request: body(
    z
      .strictObject({
        productId: idSchema(),
        kind: z.enum(PRICE_KINDS),
        planId: idSchema().optional(),
        featureKey: KEY.optional(),
        monthlyAmount: AMOUNT,
        onceAmount: AMOUNT.nullable().optional(),
      })
      .openapi("PriceInput", {
        example: { productId: "prod_01J...", kind: "plan", planId: "plan_01J...", monthlyAmount: 4900 },
      }),
  ),
  responses: { 201: json(Price), ...problemResponses },
});

const get = defineRoute({
  method: "get",
  path: "/v1/prices/{id}",
  operationId: "prices.get",
  policy: requireCredential,
  request: { params: IdParam },
  responses: { 200: json(Price), ...problemResponses },
});

const update = defineRoute({
  method: "patch",
  path: "/v1/prices/{id}",
  operationId: "prices.update",
  policy: requireCredential,
  request: {
    params: IdParam,
    ...body(
      z
        .strictObject({ monthlyAmount: AMOUNT.optional(), onceAmount: AMOUNT.nullable().optional() })
        .openapi("PricePatch"),
    ),
  },
  responses: { 200: json(Price), ...problemResponses },
});

const archive = defineRoute({
  method: "post",
  path: "/v1/prices/{id}/archive",
  operationId: "prices.archive",
  policy: requireCredential,
  request: { params: IdParam },
  responses: { 200: json(Price), ...problemResponses },
});

const unarchive = defineRoute({
  method: "post",
  path: "/v1/prices/{id}/unarchive",
  operationId: "prices.unarchive",
  policy: requireCredential,
  request: { params: IdParam },
  responses: { 200: json(Price), ...problemResponses },
});

export function registerRoutes(app: App) {
  app.openapi(list, async (c) => c.json(await listPrices(c.var.deps, currentPrincipal(c), c.req.valid("query")), 200));
  app.openapi(create, async (c) => {
    const { productId, ...input } = c.req.valid("json");
    return c.json(await createPrice(c.var.deps, currentPrincipal(c), productId, input), 201);
  });
  app.openapi(get, async (c) => c.json(await getPrice(c.var.deps, currentPrincipal(c), c.req.valid("param").id), 200));
  app.openapi(update, async (c) =>
    c.json(await updatePrice(c.var.deps, currentPrincipal(c), c.req.valid("param").id, c.req.valid("json")), 200),
  );
  app.openapi(archive, async (c) =>
    c.json(await setPriceArchived(c.var.deps, currentPrincipal(c), c.req.valid("param").id, true), 200),
  );
  app.openapi(unarchive, async (c) =>
    c.json(await setPriceArchived(c.var.deps, currentPrincipal(c), c.req.valid("param").id, false), 200),
  );
}
