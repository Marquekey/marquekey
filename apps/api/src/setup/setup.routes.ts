import { z } from "@hono/zod-openapi";
import { PUBLIC } from "../infra/authz.ts";
import type { App } from "../infra/context.ts";
import { body, defineRoute, json, problemResponses } from "../infra/http.ts";
import { completeSetup, getSetupStatus } from "./setup.service.ts";

const status = defineRoute({
  method: "get",
  path: "/v1/setup",
  operationId: "setup.get",
  policy: PUBLIC,
  responses: { 200: json(z.object({ isRequired: z.boolean() }).openapi("SetupStatus")) },
});

const complete = defineRoute({
  method: "post",
  path: "/v1/setup",
  operationId: "setup.complete",
  policy: PUBLIC,
  secrets: ["token", "password"],
  request: body(
    z
      .strictObject({
        token: z.string().min(1).max(128),
        email: z.email().max(320),
        name: z.string().trim().min(1).max(100),
        password: z.string().min(1).max(128),
        vendorName: z.string().trim().min(1).max(100).optional(),
        locale: z.string().max(10).optional(),
      })
      .openapi("SetupInput", {
        example: {
          token: "mk_setup_example",
          email: "owner@marquekey.com",
          name: "Owner",
          password: "correct horse battery",
        },
      }),
  ),
  responses: {
    201: json(
      z
        .object({
          user: z.object({ id: z.string(), email: z.string(), name: z.string() }),
          vendor: z.object({ id: z.string(), name: z.string(), slug: z.string() }),
        })
        .openapi("SetupResult"),
    ),
    ...problemResponses,
  },
});

export function registerRoutes(app: App) {
  app.openapi(status, async (c) => c.json(await getSetupStatus(c.var.deps), 200));
  app.openapi(complete, async (c) => c.json(await completeSetup(c.var.deps, c.req.valid("json"), c.var.clientIp), 201));
}
