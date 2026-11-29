import { z } from "@hono/zod-openapi";
import { currentPrincipal, requireCredential } from "../infra/authz.ts";
import type { App } from "../infra/context.ts";
import { defineRoute, idSchema, json, PageQuery, page, problemResponses } from "../infra/http.ts";
import { listEvents } from "./events.service.ts";

const Event = z
  .object({
    id: z.string(),
    at: z.string(),
    mode: z.string().nullable(),
    productId: z.string().nullable(),
    actorType: z.string(),
    actorId: z.string().nullable(),
    action: z.string(),
    licenseId: z.string().nullable(),
    customerId: z.string().nullable(),
    requestId: z.string().nullable(),
    data: z.record(z.string(), z.unknown()),
  })
  .openapi("Event");

const ACTION_FILTER = /^[a-z][a-z0-9_]*(\.([a-z][a-z0-9_]*|\*))?$/;

const list = defineRoute({
  method: "get",
  path: "/v1/events",
  operationId: "events.list",
  policy: requireCredential,
  request: {
    query: PageQuery.extend({
      productId: idSchema().optional(),
      licenseId: idSchema().optional(),
      customerId: idSchema().optional(),
      action: z.string().max(100).regex(ACTION_FILTER).optional(),
      actorId: z.string().max(64).optional(),
      from: z.iso.datetime({ offset: true }).optional(),
      to: z.iso.datetime({ offset: true }).optional(),
    }),
  },
  responses: { 200: json(page(Event)), ...problemResponses },
});

export function registerRoutes(app: App) {
  app.openapi(list, async (c) => c.json(await listEvents(c.var.deps, currentPrincipal(c), c.req.valid("query")), 200));
}
