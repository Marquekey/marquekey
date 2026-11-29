import { z } from "@hono/zod-openapi";
import { SETTINGS } from "@marquekey/platform/settings";
import {
  SIMULATOR_SCENARIOS,
  SIMULATOR_STATUSES,
  simulatorSummarySchema,
  usageProfileSchema,
} from "@marquekey/platform/simulator/simulator.contract";
import { currentPrincipal, requireCredential } from "../infra/authz.ts";
import type { App } from "../infra/context.ts";
import { body, defineRoute, IdParam, json, PageQuery, page, problemResponses } from "../infra/http.ts";
import { cancelRun, createRun, getRun, listRuns } from "./simulator.service.ts";

const SimulatorRun = z
  .object({
    id: z.string(),
    productId: z.string(),
    licenseId: z.string(),
    scenario: z.enum(SIMULATOR_SCENARIOS),
    instances: z.number().int(),
    minutes: z.number().int(),
    usageProfile: z.string(),
    status: z.enum(SIMULATOR_STATUSES),
    cancelRequested: z.boolean(),
    summary: simulatorSummarySchema.nullable(),
    createdAt: z.string(),
    startedAt: z.string().nullable(),
    endedAt: z.string().nullable(),
  })
  .openapi("SimulatorRun");

const create = defineRoute({
  method: "post",
  path: "/v1/dev/simulator/runs",
  operationId: "simulator.create",
  policy: requireCredential,
  summary: "Start a simulator run against a test license; the worker runs it and deactivates its instances at the end",
  secrets: ["licenseKey"],
  request: body(
    z
      .strictObject({
        licenseId: z.string().min(1).max(64),
        licenseKey: z.string().min(1).max(200),
        scenario: z.enum(SIMULATOR_SCENARIOS),
        instances: SETTINGS["simulator.maxInstances"].schema,
        minutes: SETTINGS["simulator.maxMinutes"].schema,
        usageProfile: usageProfileSchema.default("constant"),
      })
      .openapi("SimulatorRunInput", {
        example: {
          licenseId: "lic_01JB0000000000000000000000",
          licenseKey: "mk_lic_test_...",
          scenario: "activate",
          instances: 50,
          minutes: 1,
        },
      }),
  ),
  responses: { 201: json(SimulatorRun, "Queued"), ...problemResponses },
});

const list = defineRoute({
  method: "get",
  path: "/v1/dev/simulator/runs",
  operationId: "simulator.list",
  policy: requireCredential,
  request: { query: PageQuery },
  responses: { 200: json(page(SimulatorRun)), ...problemResponses },
});

const get = defineRoute({
  method: "get",
  path: "/v1/dev/simulator/runs/{id}",
  operationId: "simulator.get",
  policy: requireCredential,
  request: { params: IdParam },
  responses: { 200: json(SimulatorRun), ...problemResponses },
});

const cancel = defineRoute({
  method: "post",
  path: "/v1/dev/simulator/runs/{id}/cancel",
  operationId: "simulator.cancel",
  policy: requireCredential,
  summary: "Stop a run: it deactivates its instances and ends as cancelled",
  request: { params: IdParam },
  responses: { 200: json(SimulatorRun), ...problemResponses },
});

export function registerRoutes(app: App) {
  app.openapi(create, async (c) => c.json(await createRun(c.var.deps, currentPrincipal(c), c.req.valid("json")), 201));
  app.openapi(list, async (c) => c.json(await listRuns(c.var.deps, currentPrincipal(c), c.req.valid("query")), 200));
  app.openapi(get, async (c) => c.json(await getRun(c.var.deps, currentPrincipal(c), c.req.valid("param").id), 200));
  app.openapi(cancel, async (c) =>
    c.json(await cancelRun(c.var.deps, currentPrincipal(c), c.req.valid("param").id), 200),
  );
}
