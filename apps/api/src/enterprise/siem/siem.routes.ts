import { z } from "@hono/zod-openapi";
import { SIEM_DESTINATION_STATUSES, SIEM_PROVIDERS } from "@marquekey/db/enterprise/siem";
import { defineMessage } from "@marquekey/i18n";
import { currentPrincipal, requireCredential } from "../../infra/authz.ts";
import type { App } from "../../infra/context.ts";
import {
  body,
  defineRoute,
  IdParam,
  json,
  PageQuery,
  page,
  problemResponses,
  StatusResponse,
} from "../../infra/http.ts";
import {
  createDestination,
  deleteDestination,
  getDestination,
  listDestinations,
  pauseDestination,
  replayDestination,
  resumeDestination,
  testDestination,
  updateDestination,
} from "./siem.service.ts";

const Destination = z
  .object({
    id: z.string(),
    name: z.string(),
    provider: z.enum(SIEM_PROVIDERS),
    config: z.record(z.string(), z.unknown()),
    eventFilter: z.array(z.string()),
    productIds: z.array(z.string()).nullable(),
    status: z.enum(SIEM_DESTINATION_STATUSES),
    lastError: z.string().nullable(),
    lastDeliveredAt: z.string().nullable(),
    cursorAt: z.string().nullable(),
    failingSince: z.string().nullable(),
    nextAttemptAt: z.string().nullable(),
    createdAt: z.string(),
  })
  .openapi("SiemDestination");

const SECRET_FIELDS = ["headerValue", "hmacSecret", "token", "apiKey", "password", "sourceToken"];

const text = z.string().max(2048);
const secretText = z.string().max(4096);
const name = z.string().trim().min(1).max(80);
const eventFilter = z.array(z.string().min(1).max(100)).max(100);
const productIds = z.array(z.string().min(1).max(100)).max(100);

const Config = z
  .strictObject({
    url: text.optional(),
    headerName: text.optional(),
    endpoint: text.optional(),
    index: text.optional(),
    sourcetype: text.optional(),
    site: text.optional(),
    username: text.optional(),
    tenantId: text.optional(),
    ingestingHost: text.optional(),
  })
  .openapi("SiemConfig");

const Secrets = z
  .strictObject({
    headerValue: secretText.optional(),
    hmacSecret: secretText.optional(),
    token: secretText.optional(),
    apiKey: secretText.optional(),
    password: secretText.optional(),
    sourceToken: secretText.optional(),
  })
  .openapi("SiemSecrets");

const list = defineRoute({
  method: "get",
  path: "/v1/siem/destinations",
  operationId: "siem.list",
  policy: requireCredential,
  capability: "events.siem",
  whenLocked: "open",
  request: { query: PageQuery },
  responses: { 200: json(page(Destination)), ...problemResponses },
});

const get = defineRoute({
  method: "get",
  path: "/v1/siem/destinations/{id}",
  operationId: "siem.get",
  policy: requireCredential,
  capability: "events.siem",
  whenLocked: "open",
  request: { params: IdParam },
  responses: { 200: json(Destination), ...problemResponses },
});

const create = defineRoute({
  method: "post",
  path: "/v1/siem/destinations",
  operationId: "siem.create",
  policy: requireCredential,
  capability: "events.siem",
  secrets: SECRET_FIELDS,
  request: body(
    z
      .strictObject({
        name,
        provider: z.enum(SIEM_PROVIDERS),
        config: Config,
        secrets: Secrets.default({}),
        eventFilter: eventFilter.default([]),
        productIds: productIds.nullable().default(null),
      })
      .openapi("SiemDestinationInput", {
        example: {
          name: "Splunk production",
          provider: "splunk",
          config: { endpoint: "https://siem.marquekey.com" },
          secrets: { token: "00000000-0000-0000-0000-000000000000" },
          eventFilter: ["license.*"],
          productIds: null,
        },
      }),
  ),
  responses: { 201: json(Destination, "Created; the secrets are never returned"), ...problemResponses },
});

const update = defineRoute({
  method: "patch",
  path: "/v1/siem/destinations/{id}",
  operationId: "siem.update",
  policy: requireCredential,
  capability: "events.siem",
  secrets: SECRET_FIELDS,
  request: {
    params: IdParam,
    ...body(
      z
        .strictObject({
          name: name.optional(),
          config: Config.optional(),
          secrets: Secrets.optional(),
          eventFilter: eventFilter.optional(),
          productIds: productIds.nullable().optional(),
        })
        .refine(
          (value) => Object.values(value).some((field) => field !== undefined),
          defineMessage("nothing to update").id,
        )
        .openapi("SiemDestinationPatch", { example: { eventFilter: ["license.*", "activation.*"] } }),
    ),
  },
  responses: { 200: json(Destination), ...problemResponses },
});

const remove = defineRoute({
  method: "delete",
  path: "/v1/siem/destinations/{id}",
  operationId: "siem.delete",
  policy: requireCredential,
  capability: "events.siem",
  request: { params: IdParam },
  responses: { 200: json(StatusResponse), ...problemResponses },
});

const test = defineRoute({
  method: "post",
  path: "/v1/siem/destinations/{id}/test",
  operationId: "siem.test",
  policy: requireCredential,
  capability: "events.siem",
  request: { params: IdParam },
  responses: {
    200: json(
      z
        .object({
          ok: z.boolean(),
          status: z.number().int().nullable(),
          error: z.string().nullable(),
          durationMs: z.number().int(),
        })
        .openapi("SiemTestResult"),
    ),
    ...problemResponses,
  },
});

const pause = defineRoute({
  method: "post",
  path: "/v1/siem/destinations/{id}/pause",
  operationId: "siem.pause",
  policy: requireCredential,
  capability: "events.siem",
  request: { params: IdParam },
  responses: { 200: json(Destination), ...problemResponses },
});

const resume = defineRoute({
  method: "post",
  path: "/v1/siem/destinations/{id}/resume",
  operationId: "siem.resume",
  policy: requireCredential,
  capability: "events.siem",
  request: { params: IdParam },
  responses: { 200: json(Destination), ...problemResponses },
});

const replay = defineRoute({
  method: "post",
  path: "/v1/siem/destinations/{id}/replay",
  operationId: "siem.replay",
  policy: requireCredential,
  capability: "events.siem",
  request: {
    params: IdParam,
    query: z.object({ from: z.iso.datetime().openapi({ example: "2025-12-15T00:00:00.000Z" }) }),
  },
  responses: { 200: json(Destination), ...problemResponses },
});

export function registerRoutes(app: App) {
  app.openapi(list, async (c) =>
    c.json(await listDestinations(c.var.deps, currentPrincipal(c), c.req.valid("query")), 200),
  );
  app.openapi(get, async (c) =>
    c.json(await getDestination(c.var.deps, currentPrincipal(c), c.req.valid("param").id), 200),
  );
  app.openapi(create, async (c) =>
    c.json(await createDestination(c.var.deps, currentPrincipal(c), c.req.valid("json")), 201),
  );
  app.openapi(update, async (c) =>
    c.json(await updateDestination(c.var.deps, currentPrincipal(c), c.req.valid("param").id, c.req.valid("json")), 200),
  );
  app.openapi(remove, async (c) => {
    await deleteDestination(c.var.deps, currentPrincipal(c), c.req.valid("param").id);
    return c.json({ status: true as const }, 200);
  });
  app.openapi(test, async (c) =>
    c.json(await testDestination(c.var.deps, currentPrincipal(c), c.req.valid("param").id), 200),
  );
  app.openapi(pause, async (c) =>
    c.json(await pauseDestination(c.var.deps, currentPrincipal(c), c.req.valid("param").id), 200),
  );
  app.openapi(resume, async (c) =>
    c.json(await resumeDestination(c.var.deps, currentPrincipal(c), c.req.valid("param").id), 200),
  );
  app.openapi(replay, async (c) =>
    c.json(
      await replayDestination(
        c.var.deps,
        currentPrincipal(c),
        c.req.valid("param").id,
        new Date(c.req.valid("query").from),
      ),
      200,
    ),
  );
}
