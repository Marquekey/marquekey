import { z } from "@hono/zod-openapi";
import { LIVE_OR_TEST_MODES, modeSchema } from "@marquekey/contracts/primitives";
import { SALE_MODES } from "@marquekey/db/products";
import { currentPrincipal, requireCookieSession, requireCredential } from "../infra/authz.ts";
import type { App } from "../infra/context.ts";
import { body, defineRoute, IdParam, json, PageQuery, page, problemResponses } from "../infra/http.ts";
import { SLUG } from "../infra/product-slug.ts";
import { ROOT_FILE_EXAMPLE, RootFile } from "../trust/trust.schemas.ts";
import { importProductPackage, LOCALE, ProductPackage } from "./products.package.ts";
import {
  createProduct,
  getProduct,
  goLive,
  goLiveChecklist,
  listProducts,
  restoreProduct,
  setArchived,
  updateProduct,
} from "./products.service.ts";

export const Product = z
  .object({
    id: z.string(),
    slug: z.string(),
    name: z.string(),
    defaultLocale: z.string(),
    srcUrl: z.string().nullable(),
    hostnameReporting: z.boolean(),
    labelsReporting: z.boolean(),
    customerNameInDocument: z.boolean(),
    saleMode: z.enum(SALE_MODES),
    modes: z.array(
      z.object({
        mode: modeSchema,
        trustMode: z.enum(["simple", "chain"]),
        hasRoot: z.boolean(),
        wentLiveAt: z.string().nullable(),
      }),
    ),
    archivedAt: z.string().nullable(),
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .openapi("Product");

const list = defineRoute({
  method: "get",
  path: "/v1/products",
  operationId: "products.list",
  policy: requireCredential,
  request: { query: PageQuery.extend({ archived: z.enum(["include", "only"]).optional() }) },
  responses: { 200: json(page(Product)), ...problemResponses },
});

const get = defineRoute({
  method: "get",
  path: "/v1/products/{id}",
  operationId: "products.get",
  policy: requireCredential,
  request: { params: IdParam },
  responses: { 200: json(Product), ...problemResponses },
});

const create = defineRoute({
  method: "post",
  path: "/v1/products",
  operationId: "products.create",
  policy: requireCredential,
  request: body(
    z
      .strictObject({
        slug: SLUG,
        name: z.string().trim().min(1).max(100),
        defaultLocale: LOCALE.optional(),
        saleMode: z.enum(SALE_MODES).optional(),
      })
      .openapi("ProductInput", { example: { slug: "acme-server", name: "Acme Server" } }),
  ),
  responses: { 201: json(Product), ...problemResponses },
});

const restore = defineRoute({
  method: "post",
  path: "/v1/products/restore",
  operationId: "products.restore",
  policy: requireCookieSession,
  secrets: ["privateKey"],
  request: body(
    z
      .strictObject({
        slug: SLUG,
        name: z.string().trim().min(1).max(100),
        defaultLocale: LOCALE.optional(),
        saleMode: z.enum(SALE_MODES).optional(),
        roots: z.array(RootFile).min(1).max(LIVE_OR_TEST_MODES.length),
      })
      .openapi("ProductRestoreInput", {
        example: { slug: "acme-server", name: "Acme Server", roots: [ROOT_FILE_EXAMPLE] },
      }),
  ),
  responses: { 201: json(Product), ...problemResponses },
});

const importPackage = defineRoute({
  method: "post",
  path: "/v1/products/import-package",
  operationId: "products.importPackage",
  policy: requireCookieSession,
  request: body(ProductPackage),
  responses: { 200: json(Product), ...problemResponses },
});

const update = defineRoute({
  method: "patch",
  path: "/v1/products/{id}",
  operationId: "products.update",
  policy: requireCredential,
  request: {
    params: IdParam,
    ...body(
      z
        .strictObject({
          name: z.string().trim().min(1).max(100).optional(),
          defaultLocale: LOCALE.optional(),
          srcUrl: z.string().min(1).max(300).nullable().optional(),
          keepAlias: z.boolean().optional(),
          hostnameReporting: z.boolean().optional(),
          labelsReporting: z.boolean().optional(),
          customerNameInDocument: z.boolean().optional(),
        })
        .openapi("ProductPatch"),
    ),
  },
  responses: { 200: json(Product), ...problemResponses },
});

const archive = defineRoute({
  method: "post",
  path: "/v1/products/{id}/archive",
  operationId: "products.archive",
  policy: requireCredential,
  request: { params: IdParam },
  responses: { 200: json(Product), ...problemResponses },
});

const unarchive = defineRoute({
  method: "post",
  path: "/v1/products/{id}/unarchive",
  operationId: "products.unarchive",
  policy: requireCredential,
  request: { params: IdParam },
  responses: { 200: json(Product), ...problemResponses },
});

const GoLiveChecklist = z
  .object({
    productId: z.string(),
    items: z.array(
      z.object({
        id: z.string(),
        owner: z.string(),
        label: z.string(),
        required: z.boolean(),
        done: z.boolean(),
      }),
    ),
    ready: z.boolean(),
  })
  .openapi("GoLiveChecklist");

const checklist = defineRoute({
  method: "get",
  path: "/v1/products/{id}/modes/live/go-live",
  operationId: "products.goLiveChecklist",
  policy: requireCredential,
  request: { params: IdParam },
  responses: { 200: json(GoLiveChecklist), ...problemResponses },
});

const live = defineRoute({
  method: "post",
  path: "/v1/products/{id}/modes/live/activate",
  operationId: "products.goLive",
  policy: requireCookieSession,
  request: { params: IdParam },
  responses: { 200: json(Product), ...problemResponses },
});

export function registerRoutes(app: App) {
  app.openapi(list, async (c) =>
    c.json(await listProducts(c.var.deps, currentPrincipal(c), c.req.valid("query")), 200),
  );
  app.openapi(get, async (c) =>
    c.json(await getProduct(c.var.deps, currentPrincipal(c), c.req.valid("param").id), 200),
  );
  app.openapi(create, async (c) =>
    c.json(await createProduct(c.var.deps, currentPrincipal(c), c.req.valid("json")), 201),
  );
  app.openapi(restore, async (c) =>
    c.json(await restoreProduct(c.var.deps, currentPrincipal(c), c.req.valid("json")), 201),
  );
  app.openapi(importPackage, async (c) =>
    c.json(await importProductPackage(c.var.deps, currentPrincipal(c), c.req.valid("json")), 200),
  );
  app.openapi(update, async (c) =>
    c.json(await updateProduct(c.var.deps, currentPrincipal(c), c.req.valid("param").id, c.req.valid("json")), 200),
  );
  app.openapi(archive, async (c) =>
    c.json(await setArchived(c.var.deps, currentPrincipal(c), c.req.valid("param").id, true), 200),
  );
  app.openapi(unarchive, async (c) =>
    c.json(await setArchived(c.var.deps, currentPrincipal(c), c.req.valid("param").id, false), 200),
  );
  app.openapi(checklist, async (c) =>
    c.json(await goLiveChecklist(c.var.deps, currentPrincipal(c), c.req.valid("param").id, c.var.locale), 200),
  );
  app.openapi(live, async (c) =>
    c.json(await goLive(c.var.deps, currentPrincipal(c), c.req.valid("param").id, c.var.locale), 200),
  );
}
