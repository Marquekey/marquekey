import { z } from "@hono/zod-openapi";
import { currentPrincipal, requireCredential } from "../infra/authz.ts";
import type { App } from "../infra/context.ts";
import { body, defineRoute, idSchema, json, PageQuery, page, problemResponses, StatusResponse } from "../infra/http.ts";
import { WEBHOOK_EVENTS } from "../webhooks/webhooks.service.ts";
import {
  endListenSession,
  listListenDeliveries,
  recordListenResult,
  rotateListenSecret,
  triggerListenEvent,
} from "./dev-listen.service.ts";
import { openListenStream } from "./dev-listen.stream.ts";

const EVENT_PATTERN = /^(\*|[a-z][a-z0-9_]*\.(\*|[a-z][a-z0-9_]*))$/;
const MAX_PATTERNS = 100;

const eventPatterns = z
  .string()
  .max(4000)
  .transform((value) =>
    value
      .split(",")
      .map((item) => item.trim())
      .filter((item) => item.length > 0),
  )
  .pipe(z.array(z.string().regex(EVENT_PATTERN)).max(MAX_PATTERNS));

const ListenDelivery = z
  .object({
    id: z.string(),
    target: z.literal("cli"),
    sessionId: z.string(),
    eventId: z.string(),
    eventAction: z.string().nullable(),
    status: z.enum(["pending", "delivered", "failed", "dead"]),
    attempts: z.number(),
    lastResponseCode: z.number().nullable(),
    lastError: z.string().nullable(),
    deliveredAt: z.string().nullable(),
    createdAt: z.string(),
  })
  .openapi("ListenDelivery");

const stream = defineRoute({
  method: "get",
  path: "/v1/dev/listen",
  operationId: "devListen.stream",
  policy: requireCredential,
  summary:
    "Receive the webhook events of test mode as server-sent events (ready, delivery, ended); the first event carries the signing secret",
  request: {
    query: z.object({
      events: eventPatterns.optional().openapi({ type: "string", example: "license.*,activation.created" }),
      productId: idSchema().optional(),
    }),
    headers: z.object({ "last-event-id": z.string().max(200).optional() }),
  },
  responses: {
    200: { description: "Event stream", content: { "text/event-stream": { schema: z.string() } } },
    ...problemResponses,
  },
});

const end = defineRoute({
  method: "delete",
  path: "/v1/dev/listen/{id}",
  operationId: "devListen.end",
  policy: requireCredential,
  summary: "End a listen session; its deliveries stay in the history",
  request: { params: z.object({ id: idSchema().openapi({ example: "lst_01JB0000000000000000000000" }) }) },
  responses: { 200: json(StatusResponse), ...problemResponses },
});

const rotateSecret = defineRoute({
  method: "post",
  path: "/v1/dev/listen/rotate-secret",
  operationId: "devListen.rotateSecret",
  policy: requireCredential,
  summary: "Replace the signing secret of listen for this credential; the next listen stream carries the new one",
  responses: { 200: json(StatusResponse), ...problemResponses },
});

const trigger = defineRoute({
  method: "post",
  path: "/v1/dev/listen/trigger",
  operationId: "devListen.trigger",
  policy: requireCredential,
  summary: "Send a synthetic test event to the open listen sessions of this credential, without changing any data",
  request: body(
    z
      .strictObject({ event: z.enum(WEBHOOK_EVENTS), productId: idSchema().optional() })
      .openapi("ListenTrigger", { example: { event: "license.created" } }),
  ),
  responses: { 200: json(z.object({ sessions: z.number() }).openapi("ListenTriggered")), ...problemResponses },
});

const listDeliveries = defineRoute({
  method: "get",
  path: "/v1/dev/listen-deliveries",
  operationId: "devListen.listDeliveries",
  policy: requireCredential,
  summary: "List the deliveries sent to marquekey listen sessions, newest first",
  request: { query: PageQuery },
  responses: { 200: json(page(ListenDelivery)), ...problemResponses },
});

const recordResult = defineRoute({
  method: "post",
  path: "/v1/dev/listen-deliveries/{id}/result",
  operationId: "devListen.recordResult",
  policy: requireCredential,
  summary: "Report what the local app answered to a delivery forwarded by marquekey listen",
  request: {
    params: z.object({ id: idSchema().openapi({ example: "whd_01JB0000000000000000000000" }) }),
    ...body(
      z
        .strictObject({
          status: z.number().int().min(100).max(599).nullable(),
          error: z.enum(["unreachable", "timeout"]).optional(),
        })
        .openapi("ListenResult", { example: { status: 200 } }),
    ),
  },
  responses: { 200: json(ListenDelivery), ...problemResponses },
});

export function registerRoutes(app: App) {
  app.openapi(stream, async (c) => {
    const query = c.req.valid("query");
    const headers = c.req.valid("header");
    return c.body(
      await openListenStream(
        c.var.deps,
        currentPrincipal(c),
        { events: query.events ?? [], productId: query.productId, lastEventId: headers["last-event-id"] },
        c.req.raw.signal,
      ),
      200,
      { "content-type": "text/event-stream", "cache-control": "no-store", "x-accel-buffering": "no" },
    );
  });
  app.openapi(end, async (c) => {
    await endListenSession(c.var.deps, currentPrincipal(c), c.req.valid("param").id);
    return c.json({ status: true as const }, 200);
  });
  app.openapi(rotateSecret, async (c) => {
    await rotateListenSecret(c.var.deps, currentPrincipal(c));
    return c.json({ status: true as const }, 200);
  });
  app.openapi(trigger, async (c) =>
    c.json(await triggerListenEvent(c.var.deps, currentPrincipal(c), c.req.valid("json")), 200),
  );
  app.openapi(listDeliveries, async (c) =>
    c.json(await listListenDeliveries(c.var.deps, currentPrincipal(c), c.req.valid("query")), 200),
  );
  app.openapi(recordResult, async (c) =>
    c.json(
      await recordListenResult(c.var.deps, currentPrincipal(c), c.req.valid("param").id, c.req.valid("json")),
      200,
    ),
  );
}
