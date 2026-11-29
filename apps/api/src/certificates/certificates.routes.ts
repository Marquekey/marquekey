import { z } from "@hono/zod-openapi";
import { PUBLIC } from "../infra/authz.ts";
import type { App } from "../infra/context.ts";
import { defineRoute, problemResponses } from "../infra/http.ts";
import { answerAcmeChallenge } from "./certificates.service.ts";

const acmeChallenge = defineRoute({
  method: "get",
  path: "/.well-known/acme-challenge/{token}",
  operationId: "acmeChallenge.get",
  policy: PUBLIC,
  hide: true,
  request: { params: z.object({ token: z.string() }) },
  responses: {
    200: { description: "Key authorization", content: { "text/plain": { schema: z.string() } } },
    ...problemResponses,
  },
});

export function registerRoutes(app: App) {
  app.openapi(acmeChallenge, async (c) =>
    c.text(await answerAcmeChallenge(c.var.deps, c.req.valid("param").token), 200),
  );
}
