import { z } from "@hono/zod-openapi";
import type { App } from "../infra/context.ts";
import { body, defineRoute, json, problemResponses } from "../infra/http.ts";
import { importRootKey, listRootKeys } from "./root-keys.service.ts";

const RootKey = z.object({
  kid: z.string(),
  vendorId: z.string(),
  productId: z.string(),
  mode: z.enum(["test", "live"]),
  publicKey: z.string(),
  subs: z.array(z.string()),
  revoked: z.array(z.string()),
  revocationSeq: z.number().int().nullable(),
  createdAt: z.string(),
});

const list = defineRoute(
  { user: true },
  { method: "get", path: "/v1/root-keys", responses: { 200: json(z.array(RootKey)), ...problemResponses } },
);

const create = defineRoute(
  { user: true },
  {
    method: "post",
    path: "/v1/root-keys",
    request: body(z.strictObject({ file: z.record(z.string(), z.unknown()) })),
    responses: { 201: json(RootKey), ...problemResponses },
  },
);

export function registerRootKeys(app: App) {
  app.openapi(list, async (c) => c.json(await listRootKeys(c.var.deps), 200));
  app.openapi(create, async (c) => c.json(await importRootKey(c.var.deps, c.req.valid("json")), 201));
}
