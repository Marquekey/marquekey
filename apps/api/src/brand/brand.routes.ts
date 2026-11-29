import { z } from "@hono/zod-openapi";
import { defineMessage } from "@marquekey/i18n";
import { poweredByLink } from "../cloud-plans/cloud-plans.service.ts";
import { currentPrincipal, PUBLIC, requireCredential } from "../infra/authz.ts";
import type { App } from "../infra/context.ts";
import { AppError } from "../infra/errors.ts";
import { siteHostOf, siteRootOf } from "../infra/host-routing.ts";
import { body, defineRoute, IdParam, json, PageQuery, page, problemResponses } from "../infra/http.ts";
import { siteTextsOfHost } from "../text-overrides/text-overrides.resolve.ts";
import {
  AssetKind,
  AssetUpload,
  BrandInput,
  BrandPatch,
  BrandPreviewInput,
  BrandPreviewSchema,
  BrandSchema,
  PublicBrandSchema,
} from "./brand.schemas.ts";
import {
  brandOfHost,
  createBrand,
  getBrand,
  listBrands,
  previewBrand,
  putBrandAsset,
  readOwnedBrandAsset,
  readPublicAsset,
  removeBrandAsset,
  updateBrand,
} from "./brand.service.ts";
import { renderThemeCss } from "./brand.theme.ts";

const REVALIDATE = "no-cache";

const AssetParams = z.object({ id: IdParam.shape.id, kind: AssetKind });
const PublicAssetKind = z.enum(["logo-light", "logo-dark", "favicon", "font"]);
const PublicBrandQuery = z.object({
  product: z.string().min(1).max(100).optional(),
  locale: z.string().min(2).max(35).optional(),
});
const PublicAssetQuery = z.object({ brand: z.string().min(1).max(100).optional() });
const assetResponses = { 200: { description: "Asset" }, ...problemResponses };

const list = defineRoute({
  method: "get",
  path: "/v1/brands",
  operationId: "brands.list",
  policy: requireCredential,
  request: { query: PageQuery },
  responses: { 200: json(page(BrandSchema)), ...problemResponses },
});

const create = defineRoute({
  method: "post",
  path: "/v1/brands",
  operationId: "brands.create",
  policy: requireCredential,
  request: body(BrandInput),
  responses: { 201: json(BrandSchema), ...problemResponses },
});

const preview = defineRoute({
  method: "post",
  path: "/v1/brands/preview",
  operationId: "brands.preview",
  policy: requireCredential,
  request: body(BrandPreviewInput),
  responses: { 200: json(BrandPreviewSchema), ...problemResponses },
});

const get = defineRoute({
  method: "get",
  path: "/v1/brands/{id}",
  operationId: "brands.get",
  policy: requireCredential,
  request: { params: IdParam },
  responses: { 200: json(BrandSchema), ...problemResponses },
});

const update = defineRoute({
  method: "patch",
  path: "/v1/brands/{id}",
  operationId: "brands.update",
  policy: requireCredential,
  request: { params: IdParam, ...body(BrandPatch) },
  responses: { 200: json(BrandSchema), ...problemResponses },
});

const getAsset = defineRoute({
  method: "get",
  path: "/v1/brands/{id}/assets/{kind}",
  operationId: "brands.getAsset",
  policy: requireCredential,
  request: { params: AssetParams },
  responses: assetResponses,
});

const putAsset = defineRoute({
  method: "put",
  path: "/v1/brands/{id}/assets/{kind}",
  operationId: "brands.putAsset",
  policy: requireCredential,
  request: { params: AssetParams, ...body(AssetUpload) },
  responses: { 200: json(BrandSchema), ...problemResponses },
});

const deleteAsset = defineRoute({
  method: "delete",
  path: "/v1/brands/{id}/assets/{kind}",
  operationId: "brands.deleteAsset",
  policy: requireCredential,
  request: { params: AssetParams },
  responses: { 200: json(BrandSchema), ...problemResponses },
});

const publicBrand = defineRoute({
  method: "get",
  path: "/v1/public/brand",
  operationId: "publicBrand.get",
  policy: PUBLIC,
  request: { query: PublicBrandQuery },
  responses: { 200: json(PublicBrandSchema), ...problemResponses },
});

const publicTheme = defineRoute({
  method: "get",
  path: "/brand/theme.css",
  operationId: "publicBrand.getTheme",
  policy: PUBLIC,
  hide: true,
  responses: { 200: { description: "Theme", content: { "text/css": { schema: z.string() } } }, ...problemResponses },
});

const publicAsset = defineRoute({
  method: "get",
  path: "/brand/assets/{kind}",
  operationId: "publicBrand.getAsset",
  policy: PUBLIC,
  hide: true,
  request: { params: z.object({ kind: PublicAssetKind }), query: PublicAssetQuery },
  responses: assetResponses,
});

function decodeBase64(data: string): Uint8Array {
  const bytes = Buffer.from(data, "base64");
  if (bytes.toString("base64") !== data) {
    throw new AppError("invalid_request", defineMessage("data: must be base64"), {}, { setting: "data" });
  }
  return bytes;
}

function assetBody(asset: { contentType: string; bytes: Uint8Array; sha256: string }) {
  return [
    new Uint8Array(asset.bytes),
    200 as const,
    {
      "content-type": asset.contentType,
      "cache-control": REVALIDATE,
      etag: `"${asset.sha256}"`,
      "x-content-type-options": "nosniff",
    },
  ] as const;
}

export function registerRoutes(app: App) {
  app.openapi(list, async (c) => c.json(await listBrands(c.var.deps, currentPrincipal(c), c.req.valid("query")), 200));
  app.openapi(create, async (c) =>
    c.json(await createBrand(c.var.deps, currentPrincipal(c), c.req.valid("json")), 201),
  );
  app.openapi(preview, (c) => {
    const input = c.req.valid("json");
    return c.json(
      previewBrand({
        name: "Preview",
        colors: input.colors,
        font: null,
        radius: input.radius,
        supportEmail: null,
        supportUrl: null,
        termsUrl: null,
        privacyUrl: null,
        legalName: null,
      }),
      200,
    );
  });
  app.openapi(get, async (c) => c.json(await getBrand(c.var.deps, currentPrincipal(c), c.req.valid("param").id), 200));
  app.openapi(update, async (c) =>
    c.json(await updateBrand(c.var.deps, currentPrincipal(c), c.req.valid("param").id, c.req.valid("json")), 200),
  );
  app.openapi(getAsset, async (c) => {
    const { id, kind } = c.req.valid("param");
    return c.body(...assetBody(await readOwnedBrandAsset(c.var.deps, currentPrincipal(c), id, kind)));
  });
  app.openapi(putAsset, async (c) => {
    const { id, kind } = c.req.valid("param");
    const bytes = decodeBase64(c.req.valid("json").data);
    return c.json(await putBrandAsset(c.var.deps, currentPrincipal(c), id, kind, bytes), 200);
  });
  app.openapi(deleteAsset, async (c) => {
    const { id, kind } = c.req.valid("param");
    return c.json(await removeBrandAsset(c.var.deps, currentPrincipal(c), id, kind), 200);
  });
  app.openapi(publicBrand, async (c) => {
    const hostname = siteHostOf(c);
    const { product, locale } = c.req.valid("query");
    const brand = await brandOfHost(c.var.deps, hostname, { product, locale: locale ?? c.var.locale });
    const texts = await siteTextsOfHost(c.var.deps, hostname, { product, locale: c.var.locale });
    const assets = `${siteRootOf(c)}/brand/assets`;
    const url = (key: "logo_light" | "logo_dark" | "favicon" | "font_woff2", path: string) =>
      brand.assets[key] ? `${assets}/${path}` : null;
    return c.json(
      {
        configured: brand.configured,
        name: brand.name,
        colors: brand.colors,
        palettes: brand.palettes,
        font: brand.font,
        radius: brand.radius,
        supportEmail: brand.supportEmail,
        supportUrl: brand.supportUrl,
        termsUrl: brand.termsUrl,
        privacyUrl: brand.privacyUrl,
        legalName: brand.legalName,
        assets: {
          logoLight: url("logo_light", "logo-light"),
          logoDark: brand.assets.logo_dark ? `${assets}/logo-dark` : url("logo_light", "logo-light"),
          favicon: url("favicon", "favicon"),
          font: url("font_woff2", "font"),
        },
        texts,
        poweredBy: brand.poweredBy ? poweredByLink(c.var.locale) : null,
      },
      200,
      { "cache-control": REVALIDATE },
    );
  });
  app.openapi(publicTheme, async (c) =>
    c.body(renderThemeCss(await brandOfHost(c.var.deps, siteHostOf(c), { locale: c.var.locale })), 200, {
      "content-type": "text/css; charset=utf-8",
      "cache-control": REVALIDATE,
    }),
  );
  app.openapi(publicAsset, async (c) =>
    c.body(
      ...assetBody(
        await readPublicAsset(c.var.deps, siteHostOf(c), c.req.valid("param").kind, c.req.valid("query").brand),
      ),
    ),
  );
}
