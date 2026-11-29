import { z } from "@hono/zod-openapi";
import { setSessionCookie } from "../infra/auth.ts";
import type { App } from "../infra/context.ts";
import { body, defineRoute, json, problemResponses } from "../infra/http.ts";
import { Credentials, CurrentUser } from "../sessions/sessions.schemas.ts";
import { completeSetup, setupStatus } from "./setup.service.ts";

const status = defineRoute(
  { public: true },
  { method: "get", path: "/v1/setup", responses: { 200: json(z.object({ isComplete: z.boolean() })) } },
);

const complete = defineRoute(
  { public: true },
  {
    method: "post",
    path: "/v1/setup",
    request: body(Credentials),
    responses: { 201: json(CurrentUser), ...problemResponses },
  },
);

export function registerSetup(app: App) {
  app.openapi(status, async (c) => c.json(await setupStatus(c.var.deps), 200));
  app.openapi(complete, async (c) => {
    const result = await completeSetup(c.var.deps, c.req.valid("json"));
    setSessionCookie(c, result.token);
    return c.json({ email: result.email }, 201);
  });
}
