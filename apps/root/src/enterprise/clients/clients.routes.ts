import { z } from "@hono/zod-openapi";
import { ROOT_CLIENT_ASSET_SLOTS } from "@marquekey/db/root";
import type { App } from "../../infra/context.ts";
import { body, defineRoute, json, problemResponses } from "../../infra/http.ts";
import {
  ClientInputSchema,
  createClient,
  deleteClient,
  deleteClientAsset,
  getClient,
  listClients,
  putClientAsset,
  readClientAsset,
  restoreBrandVersion,
  setClientArchived,
  updateClient,
} from "./clients.service.ts";

export const ASSET_PATH = /^\/v1\/clients\/[^/]+\/assets\/[^/]+$/;
const ASSET_CSP = "default-src 'none'; style-src 'unsafe-inline'; sandbox";

const IdParam = z.object({ id: z.string().min(1).max(64) });
const AssetParams = IdParam.extend({ slot: z.enum(ROOT_CLIENT_ASSET_SLOTS) });

const ClientSummary = z.object({
  id: z.string(),
  slug: z.string(),
  name: z.string(),
  brandVersion: z.number(),
  archivedAt: z.string().nullable(),
  createdAt: z.string(),
});

const ClientDetail = ClientSummary.extend({
  updatedAt: z.string(),
  brand: z.record(z.string(), z.unknown()),
  assets: z.record(z.string(), z.object({ sha256: z.string(), contentType: z.string() })),
  versions: z.array(z.object({ version: z.number(), assets: z.record(z.string(), z.string()), createdAt: z.string() })),
  certificates: z.array(z.object({ id: z.string(), issuerKid: z.string(), exp: z.string(), createdAt: z.string() })),
});

const clientResponses = { 200: json(ClientDetail), ...problemResponses };

export function registerClients(app: App) {
  app.openapi(
    defineRoute(
      { user: true },
      {
        method: "get",
        path: "/v1/clients",
        request: { query: z.object({ archived: z.enum(["true", "false"]).optional() }) },
        responses: { 200: json(z.array(ClientSummary)), ...problemResponses },
      },
    ),
    async (c) => c.json(await listClients(c.var.deps, c.req.valid("query")), 200),
  );

  app.openapi(
    defineRoute(
      { user: true },
      {
        method: "post",
        path: "/v1/clients",
        request: body(ClientInputSchema),
        responses: { 201: json(ClientDetail), ...problemResponses },
      },
    ),
    async (c) => c.json(await createClient(c.var.deps, c.req.valid("json")), 201),
  );

  app.openapi(
    defineRoute(
      { user: true },
      { method: "get", path: "/v1/clients/{id}", request: { params: IdParam }, responses: clientResponses },
    ),
    async (c) => c.json(await getClient(c.var.deps, c.req.valid("param").id), 200),
  );

  app.openapi(
    defineRoute(
      { user: true },
      {
        method: "put",
        path: "/v1/clients/{id}",
        request: { params: IdParam, ...body(ClientInputSchema) },
        responses: clientResponses,
      },
    ),
    async (c) => c.json(await updateClient(c.var.deps, c.req.valid("param").id, c.req.valid("json")), 200),
  );

  app.openapi(
    defineRoute(
      { user: true },
      {
        method: "delete",
        path: "/v1/clients/{id}",
        request: { params: IdParam },
        responses: { 204: { description: "Deleted" }, ...problemResponses },
      },
    ),
    async (c) => {
      await deleteClient(c.var.deps, c.req.valid("param").id);
      return c.body(null, 204);
    },
  );

  app.openapi(
    defineRoute(
      { user: true },
      {
        method: "post",
        path: "/v1/clients/{id}/brand-versions/{version}/restore",
        request: { params: IdParam.extend({ version: z.coerce.number().int().min(1) }) },
        responses: clientResponses,
      },
    ),
    async (c) => {
      const { id, version } = c.req.valid("param");
      return c.json(await restoreBrandVersion(c.var.deps, id, version), 200);
    },
  );

  for (const [action, isArchived] of [
    ["archive", true],
    ["unarchive", false],
  ] as const) {
    app.openapi(
      defineRoute(
        { user: true },
        {
          method: "post",
          path: `/v1/clients/{id}/${action}`,
          request: { params: IdParam },
          responses: clientResponses,
        },
      ),
      async (c) => c.json(await setClientArchived(c.var.deps, c.req.valid("param").id, isArchived), 200),
    );
  }

  app.openapi(
    defineRoute(
      { user: true },
      {
        method: "put",
        path: "/v1/clients/{id}/assets/{slot}",
        request: {
          params: AssetParams,
          body: { content: { "application/octet-stream": { schema: z.string().openapi({ format: "binary" }) } } },
        },
        responses: clientResponses,
      },
    ),
    async (c) => {
      const { id, slot } = c.req.valid("param");
      return c.json(await putClientAsset(c.var.deps, id, slot, new Uint8Array(await c.req.arrayBuffer())), 200);
    },
  );

  app.openapi(
    defineRoute(
      { user: true },
      {
        method: "delete",
        path: "/v1/clients/{id}/assets/{slot}",
        request: { params: AssetParams },
        responses: clientResponses,
      },
    ),
    async (c) => {
      const { id, slot } = c.req.valid("param");
      return c.json(await deleteClientAsset(c.var.deps, id, slot), 200);
    },
  );

  app.openapi(
    defineRoute(
      { user: true },
      {
        method: "get",
        path: "/v1/clients/{id}/assets/{slot}",
        request: { params: AssetParams },
        responses: { 200: { description: "The asset" }, ...problemResponses },
      },
    ),
    async (c) => {
      const { id, slot } = c.req.valid("param");
      const asset = await readClientAsset(c.var.deps, id, slot);
      return c.body(asset.bytes, 200, {
        "content-type": asset.contentType,
        "content-security-policy": ASSET_CSP,
        "x-content-type-options": "nosniff",
      });
    },
  );
}
