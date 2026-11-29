import { z } from "@hono/zod-openapi";
import { HA_NODE_ROLES } from "@marquekey/db/enterprise/ha";
import { requireOperator } from "../../infra/authz.ts";
import type { App } from "../../infra/context.ts";
import { defineRoute, json, problemResponses } from "../../infra/http.ts";
import { checkHighAvailability, listNodes } from "./ha.service.ts";

const HaNode = z
  .object({
    id: z.string(),
    hostname: z.string(),
    version: z.string(),
    roles: z.array(z.enum(HA_NODE_ROLES)),
    startedAt: z.string(),
    lastSeenAt: z.string(),
    isStale: z.boolean(),
  })
  .openapi("HaNode");

const HaCheck = z
  .object({
    isHealthy: z.boolean(),
    liveApiNodes: z.number().int(),
    requiredApiNodes: z.number().int(),
    liveWorkerNodes: z.number().int(),
    requiredWorkerNodes: z.number().int(),
    isDatabaseWritable: z.boolean(),
    areBackupsCurrent: z.boolean(),
    lastBackupAt: z.string().nullable(),
  })
  .openapi("HaCheck");

const nodes = defineRoute({
  method: "get",
  path: "/v1/instance-admin/nodes",
  operationId: "ha.listNodes",
  policy: requireOperator,
  capability: "instance.ha",
  responses: { 200: json(z.object({ data: z.array(HaNode) }).openapi("HaNodes")), ...problemResponses },
});

const check = defineRoute({
  method: "get",
  path: "/v1/instance-admin/ha/check",
  operationId: "ha.check",
  policy: requireOperator,
  capability: "instance.ha",
  responses: { 200: json(HaCheck), ...problemResponses },
});

export function registerRoutes(app: App) {
  app.openapi(nodes, async (c) => c.json(await listNodes(c.var.deps), 200));
  app.openapi(check, async (c) => c.json(await checkHighAvailability(c.var.deps), 200));
}
