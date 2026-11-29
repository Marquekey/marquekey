import { z } from "@hono/zod-openapi";
import { RELEASE_PRIORITIES } from "@marquekey/contracts/release-manifest";
import {
  INSTANCE_UPDATE_FAILURE_CODES,
  INSTANCE_UPDATE_SOURCES,
  INSTANCE_UPDATE_STATUSES,
  INSTANCE_UPDATE_STEPS,
  INSTANCE_UPDATE_WARNINGS,
} from "@marquekey/db/instance-updates";
import { currentSession, requireOperator, requireOperatorOrToken } from "../infra/authz.ts";
import type { App } from "../infra/context.ts";
import { defineRoute, json, PageQuery, page, problemResponses } from "../infra/http.ts";
import { listUpdates, PANEL_REASONS, readUpdates, requestUpdate } from "./instance-updates.service.ts";

const InstanceUpdate = z
  .object({
    id: z.string(),
    fromVersion: z.string(),
    toVersion: z.string(),
    source: z.enum(INSTANCE_UPDATE_SOURCES),
    status: z.enum(INSTANCE_UPDATE_STATUSES),
    step: z.enum(INSTANCE_UPDATE_STEPS).nullable(),
    failureCode: z.enum(INSTANCE_UPDATE_FAILURE_CODES).nullable(),
    failureMessage: z.string().nullable(),
    warnings: z.array(z.enum(INSTANCE_UPDATE_WARNINGS)),
    createdAt: z.string(),
    startedAt: z.string().nullable(),
    finishedAt: z.string().nullable(),
  })
  .openapi("InstanceUpdate");

const InstanceUpdates = z
  .object({
    version: z.string(),
    configured: z.boolean(),
    available: z
      .object({
        version: z.string(),
        notes: z.string(),
        releasedAt: z.string(),
        priority: z.enum(RELEASE_PRIORITIES),
        minimumVersion: z.string(),
      })
      .nullable(),
    panel: z.object({ available: z.boolean(), reason: z.enum(PANEL_REASONS).nullable() }),
    updateCommand: z.string().nullable(),
    minimumUpdateCommand: z.string().nullable(),
    resumeCommand: z.string(),
    pollSeconds: z.number().int(),
    current: InstanceUpdate.extend({ stuck: z.boolean() }).nullable(),
  })
  .openapi("InstanceUpdates");

const current = defineRoute({
  method: "get",
  path: "/v1/updates",
  operationId: "updates.get",
  policy: requireOperatorOrToken,
  responses: { 200: json(InstanceUpdates), ...problemResponses },
});

const history = defineRoute({
  method: "get",
  path: "/v1/updates/history",
  operationId: "updates.list",
  policy: requireOperatorOrToken,
  request: { query: PageQuery },
  responses: { 200: json(page(InstanceUpdate)), ...problemResponses },
});

const create = defineRoute({
  method: "post",
  path: "/v1/updates",
  operationId: "updates.create",
  policy: requireOperator,
  responses: { 202: json(InstanceUpdate), ...problemResponses },
});

export function registerRoutes(app: App) {
  app.openapi(current, async (c) => c.json(await readUpdates(c.var.deps), 200));
  app.openapi(history, async (c) => c.json(await listUpdates(c.var.deps, c.req.valid("query")), 200));
  app.openapi(create, async (c) => c.json(await requestUpdate(c.var.deps, currentSession(c)), 202));
}
