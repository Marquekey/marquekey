import { z } from "@hono/zod-openapi";
import { LOCALES } from "@marquekey/i18n";
import { currentPrincipal, requireCredential } from "../infra/authz.ts";
import type { App } from "../infra/context.ts";
import { body, defineRoute, IdParam, idSchema, json, PageQuery, page, problemResponses } from "../infra/http.ts";
import {
  createSupportLevel,
  getSupportLevel,
  listSupportLevels,
  setSupportLevelArchived,
  updateSupportLevel,
} from "./support-levels.service.ts";

const AMOUNT = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const KEY = z
  .string()
  .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/)
  .min(2)
  .max(40);
const RANK = z.number().int().min(0).max(1_000);
const text = z.string().trim().min(1).max(200);
const Labels = z
  .strictObject({
    en: text,
    ...Object.fromEntries(
      LOCALES.filter((locale) => locale.code !== "en").map((locale) => [locale.code, text.optional()]),
    ),
  })
  .openapi("SupportLevelLabels");
const LevelText = z
  .strictObject({
    channels: z.string().trim().min(1).max(300),
    firstResponse: z.strictObject({ s1: text, s2: text, s3: text }).nullable(),
    includes: z.array(text).max(30),
  })
  .openapi("SupportLevelText");
const Content = z
  .strictObject(Object.fromEntries(LOCALES.map((locale) => [locale.code, LevelText.optional()])))
  .openapi("SupportLevelContent");

const SupportLevel = z
  .object({
    id: z.string(),
    productId: z.string(),
    slug: z.string(),
    rank: z.number().int(),
    labels: z.record(z.string(), z.string()),
    content: z.record(z.string(), z.unknown()),
    monthlyAmount: z.number().int().nullable(),
    archivedAt: z.string().nullable(),
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .openapi("SupportLevel");

const list = defineRoute({
  method: "get",
  path: "/v1/support-levels",
  operationId: "supportLevels.list",
  policy: requireCredential,
  request: {
    query: PageQuery.extend({
      productId: idSchema().optional(),
      archived: z.enum(["include", "only"]).optional(),
    }),
  },
  responses: { 200: json(page(SupportLevel)), ...problemResponses },
});

const create = defineRoute({
  method: "post",
  path: "/v1/support-levels",
  operationId: "supportLevels.create",
  policy: requireCredential,
  request: body(
    z
      .strictObject({
        productId: idSchema(),
        slug: KEY,
        rank: RANK,
        labels: Labels,
        content: Content.optional(),
        monthlyAmount: AMOUNT.nullable().optional(),
      })
      .openapi("SupportLevelInput", {
        example: { productId: "prod_01J...", slug: "gold", rank: 5, labels: { en: "Gold" }, monthlyAmount: 20000 },
      }),
  ),
  responses: { 201: json(SupportLevel), ...problemResponses },
});

const get = defineRoute({
  method: "get",
  path: "/v1/support-levels/{id}",
  operationId: "supportLevels.get",
  policy: requireCredential,
  request: { params: IdParam },
  responses: { 200: json(SupportLevel), ...problemResponses },
});

const update = defineRoute({
  method: "patch",
  path: "/v1/support-levels/{id}",
  operationId: "supportLevels.update",
  policy: requireCredential,
  request: {
    params: IdParam,
    ...body(
      z
        .strictObject({
          rank: RANK.optional(),
          labels: Labels.optional(),
          content: Content.optional(),
          monthlyAmount: AMOUNT.nullable().optional(),
        })
        .openapi("SupportLevelPatch"),
    ),
  },
  responses: { 200: json(SupportLevel), ...problemResponses },
});

const archive = defineRoute({
  method: "post",
  path: "/v1/support-levels/{id}/archive",
  operationId: "supportLevels.archive",
  policy: requireCredential,
  request: { params: IdParam },
  responses: { 200: json(SupportLevel), ...problemResponses },
});

const unarchive = defineRoute({
  method: "post",
  path: "/v1/support-levels/{id}/unarchive",
  operationId: "supportLevels.unarchive",
  policy: requireCredential,
  request: { params: IdParam },
  responses: { 200: json(SupportLevel), ...problemResponses },
});

export function registerRoutes(app: App) {
  app.openapi(list, async (c) =>
    c.json(await listSupportLevels(c.var.deps, currentPrincipal(c), c.req.valid("query")), 200),
  );
  app.openapi(create, async (c) => {
    const { productId, ...input } = c.req.valid("json");
    return c.json(await createSupportLevel(c.var.deps, currentPrincipal(c), productId, input), 201);
  });
  app.openapi(get, async (c) =>
    c.json(await getSupportLevel(c.var.deps, currentPrincipal(c), c.req.valid("param").id), 200),
  );
  app.openapi(update, async (c) =>
    c.json(
      await updateSupportLevel(c.var.deps, currentPrincipal(c), c.req.valid("param").id, c.req.valid("json")),
      200,
    ),
  );
  app.openapi(archive, async (c) =>
    c.json(await setSupportLevelArchived(c.var.deps, currentPrincipal(c), c.req.valid("param").id, true), 200),
  );
  app.openapi(unarchive, async (c) =>
    c.json(await setSupportLevelArchived(c.var.deps, currentPrincipal(c), c.req.valid("param").id, false), 200),
  );
}
