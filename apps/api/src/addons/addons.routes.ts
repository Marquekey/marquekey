import { z } from "@hono/zod-openapi";
import { ADDON_KINDS } from "@marquekey/db/store-pricing";
import { currentPrincipal, requireCredential } from "../infra/authz.ts";
import type { App } from "../infra/context.ts";
import { body, defineRoute, IdParam, idSchema, json, PageQuery, page, problemResponses } from "../infra/http.ts";
import { createAddon, getAddon, listAddons, setAddonArchived, updateAddon } from "./addons.service.ts";

const AMOUNT = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const UNITS = z.number().int().min(1).max(2_147_483_647);
const KEY = z.string().min(1).max(64);

const Addon = z
  .object({
    id: z.string(),
    productId: z.string(),
    kind: z.enum(ADDON_KINDS),
    limitKey: z.string().nullable(),
    unitMonthly: z.number().int().nullable(),
    unitOnce: z.number().int().nullable(),
    maxUnits: z.number().int(),
    requiresFeature: z.string().nullable(),
    archivedAt: z.string().nullable(),
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .openapi("Addon");

const list = defineRoute({
  method: "get",
  path: "/v1/addons",
  operationId: "addons.list",
  policy: requireCredential,
  request: {
    query: PageQuery.extend({
      productId: idSchema().optional(),
      kind: z.enum(ADDON_KINDS).optional(),
      archived: z.enum(["include", "only"]).optional(),
    }),
  },
  responses: { 200: json(page(Addon)), ...problemResponses },
});

const create = defineRoute({
  method: "post",
  path: "/v1/addons",
  operationId: "addons.create",
  policy: requireCredential,
  request: body(
    z
      .strictObject({
        productId: idSchema(),
        kind: z.enum(ADDON_KINDS),
        limitKey: KEY.optional(),
        unitMonthly: AMOUNT.nullable().optional(),
        unitOnce: AMOUNT.nullable().optional(),
        maxUnits: UNITS,
        requiresFeature: KEY.nullable().optional(),
      })
      .openapi("AddonInput", {
        example: { productId: "prod_01J...", kind: "support", maxUnits: 1 },
      }),
  ),
  responses: { 201: json(Addon), ...problemResponses },
});

const get = defineRoute({
  method: "get",
  path: "/v1/addons/{id}",
  operationId: "addons.get",
  policy: requireCredential,
  request: { params: IdParam },
  responses: { 200: json(Addon), ...problemResponses },
});

const update = defineRoute({
  method: "patch",
  path: "/v1/addons/{id}",
  operationId: "addons.update",
  policy: requireCredential,
  request: {
    params: IdParam,
    ...body(
      z
        .strictObject({
          unitMonthly: AMOUNT.nullable().optional(),
          unitOnce: AMOUNT.nullable().optional(),
          maxUnits: UNITS.optional(),
          requiresFeature: KEY.nullable().optional(),
        })
        .openapi("AddonPatch"),
    ),
  },
  responses: { 200: json(Addon), ...problemResponses },
});

const archive = defineRoute({
  method: "post",
  path: "/v1/addons/{id}/archive",
  operationId: "addons.archive",
  policy: requireCredential,
  request: { params: IdParam },
  responses: { 200: json(Addon), ...problemResponses },
});

const unarchive = defineRoute({
  method: "post",
  path: "/v1/addons/{id}/unarchive",
  operationId: "addons.unarchive",
  policy: requireCredential,
  request: { params: IdParam },
  responses: { 200: json(Addon), ...problemResponses },
});

export function registerRoutes(app: App) {
  app.openapi(list, async (c) => c.json(await listAddons(c.var.deps, currentPrincipal(c), c.req.valid("query")), 200));
  app.openapi(create, async (c) => {
    const { productId, ...input } = c.req.valid("json");
    return c.json(await createAddon(c.var.deps, currentPrincipal(c), productId, input), 201);
  });
  app.openapi(get, async (c) => c.json(await getAddon(c.var.deps, currentPrincipal(c), c.req.valid("param").id), 200));
  app.openapi(update, async (c) =>
    c.json(await updateAddon(c.var.deps, currentPrincipal(c), c.req.valid("param").id, c.req.valid("json")), 200),
  );
  app.openapi(archive, async (c) =>
    c.json(await setAddonArchived(c.var.deps, currentPrincipal(c), c.req.valid("param").id, true), 200),
  );
  app.openapi(unarchive, async (c) =>
    c.json(await setAddonArchived(c.var.deps, currentPrincipal(c), c.req.valid("param").id, false), 200),
  );
}
