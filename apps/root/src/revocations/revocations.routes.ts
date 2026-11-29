import { z } from "@hono/zod-openapi";
import { REVOCATION_ENTRIES_MAX } from "@marquekey/root-signing";
import type { App } from "../infra/context.ts";
import { body, defineRoute, json, problemResponses } from "../infra/http.ts";
import { signRevocations } from "./revocations.service.ts";

const sign = defineRoute(
  { user: true },
  {
    method: "post",
    path: "/v1/revocations",
    request: body(
      z.strictObject({
        rootKid: z.string().min(1).max(64),
        kids: z.array(z.string().min(1).max(64)).min(1).max(REVOCATION_ENTRIES_MAX),
      }),
    ),
    responses: {
      201: json(z.object({ revocation: z.string(), seq: z.number().int(), revoked: z.array(z.string()) })),
      ...problemResponses,
    },
  },
);

export function registerRevocations(app: App) {
  app.openapi(sign, async (c) => c.json(await signRevocations(c.var.deps, c.var.user, c.req.valid("json")), 201));
}
