import { z } from "@hono/zod-openapi";
import { ROOT_SIGNATURE_TYPES } from "@marquekey/db/root";
import type { App } from "../infra/context.ts";
import { defineRoute, json, problemResponses } from "../infra/http.ts";
import { listSignatures } from "./signatures.service.ts";

const Signature = z.object({
  id: z.string(),
  rootKid: z.string(),
  typ: z.enum(ROOT_SIGNATURE_TYPES),
  subject: z.string(),
  tokenSha256: z.string(),
  signedAt: z.string(),
});

const list = defineRoute(
  { user: true },
  {
    method: "get",
    path: "/v1/signatures",
    request: {
      query: z.object({
        rootKid: z.string().min(1).max(64).optional(),
        limit: z.coerce.number().int().min(1).max(200).default(50),
      }),
    },
    responses: { 200: json(z.array(Signature)), ...problemResponses },
  },
);

export function registerSignatures(app: App) {
  app.openapi(list, async (c) => c.json(await listSignatures(c.var.deps, c.req.valid("query")), 200));
}
