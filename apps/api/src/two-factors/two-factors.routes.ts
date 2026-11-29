import { z } from "@hono/zod-openapi";
import { currentSession, requirePendingSession } from "../infra/authz.ts";
import type { App } from "../infra/context.ts";
import { body, defineRoute, json, problemResponses } from "../infra/http.ts";
import { PasskeyAssertionBody } from "../sessions/sessions.schemas.ts";
import { stepUpSecondFactor } from "./two-factors.service.ts";

const verify = defineRoute({
  method: "post",
  path: "/v1/sessions/second-factor",
  operationId: "sessions.verifySecondFactor",
  policy: requirePendingSession,
  request: body(
    z
      .strictObject({ code: z.string().min(1).max(32).optional(), passkey: PasskeyAssertionBody.optional() })
      .openapi("SecondFactorInput"),
  ),
  responses: { 200: json(z.object({ secondFactorAt: z.string() })), ...problemResponses },
});

export function registerRoutes(app: App) {
  app.openapi(verify, async (c) =>
    c.json(await stepUpSecondFactor(c.var.deps, currentSession(c), c.req.valid("json"), c.var.clientIp), 200),
  );
}
