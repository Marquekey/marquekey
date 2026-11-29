import { z } from "@hono/zod-openapi";
import { ACTIVATION_STATUSES } from "@marquekey/contracts/enums";
import {
  activateResponseSchema,
  challengeResponseSchema,
  deactivateResponseSchema,
  heartbeatBodySchema,
  heartbeatResponseSchema,
  refreshBodySchema,
  refreshResponseSchema,
} from "@marquekey/contracts/instance";
import { currentPrincipal, PUBLIC, requireCredential } from "../infra/authz.ts";
import type { App } from "../infra/context.ts";
import {
  body,
  defineRoute,
  IdParam,
  idSchema,
  instanceBody,
  json,
  PageQuery,
  page,
  problemResponses,
} from "../infra/http.ts";
import { JWS_MAX_BYTES } from "../trust/trust.schemas.ts";

import { activateInstance } from "./activations.activate.ts";
import {
  acceptActivationEpoch,
  deactivateLostActivation,
  listActivations,
  releaseActivationSlot,
} from "./activations.dashboard.ts";
import { deactivateInstance, heartbeatInstance, issueChallenge, refreshInstance } from "./activations.instance.ts";
import { activateOffline, deactivateOffline, downloadBundle, refreshOffline } from "./activations.offline.ts";
import { requireInstanceSignature } from "./activations.signature.ts";

const INSTANCE = ["instance"];
const REQUEST_EXAMPLE = "eyJhbGciOiJFZERTQSIsInR5cCI6ImFjdGl2YXRpb24tcmVxdWVzdCtqd3QifQ.e30.c2lnbmF0dXJl";

const Activation = z
  .object({
    id: z.string(),
    licenseId: z.string(),
    productId: z.string(),
    instanceJkt: z.string(),
    epoch: z.number().int(),
    status: z.enum(ACTIVATION_STATUSES),
    hostname: z.string().nullable(),
    labels: z.record(z.string(), z.string()).nullable(),
    version: z.string().nullable(),
    isOffline: z.boolean(),
    documentExpiresAt: z.string().nullable(),
    firstSeenAt: z.string(),
    lastSeenAt: z.string(),
    lastIp: z.string().nullable(),
    deactivatedAt: z.string().nullable(),
    slotReleasedAt: z.string().nullable(),
  })
  .openapi("Activation");

const Activated = activateResponseSchema.openapi("Activated");

const activate = defineRoute({
  method: "post",
  path: "/v1/instance/activate",
  operationId: "instance.activate",
  policy: PUBLIC,
  tags: INSTANCE,
  request: {
    ...instanceBody(
      z.object({ request: z.string().min(1).max(JWS_MAX_BYTES) }).openapi("ActivateInput", {
        example: { request: REQUEST_EXAMPLE },
      }),
    ),
  },
  responses: {
    200: json(Activated, "Already active: a new document"),
    201: json(Activated, "Activated"),
    ...problemResponses,
  },
});

const refresh = defineRoute({
  method: "post",
  path: "/v1/instance/refresh",
  operationId: "instance.refresh",
  policy: requireInstanceSignature,
  tags: INSTANCE,
  request: { ...instanceBody(refreshBodySchema.openapi("RefreshInput", { example: { version: "1.0.0" } })) },
  responses: { 200: json(refreshResponseSchema.openapi("Refreshed")), ...problemResponses },
});

const heartbeat = defineRoute({
  method: "post",
  path: "/v1/instance/heartbeat",
  operationId: "instance.heartbeat",
  policy: requireInstanceSignature,
  tags: INSTANCE,
  request: {
    ...instanceBody(heartbeatBodySchema.openapi("HeartbeatInput", { example: { usage: { seats: 3 } } })),
  },
  responses: { 200: json(heartbeatResponseSchema.openapi("Heartbeat")), ...problemResponses },
});

const deactivate = defineRoute({
  method: "post",
  path: "/v1/instance/deactivate",
  operationId: "instance.deactivate",
  policy: requireInstanceSignature,
  tags: INSTANCE,
  responses: { 200: json(deactivateResponseSchema.openapi("InstanceDeactivated")), ...problemResponses },
});

const challenge = defineRoute({
  method: "get",
  path: "/v1/instance/challenge",
  operationId: "instance.challenge",
  policy: PUBLIC,
  tags: INSTANCE,
  responses: { 200: json(challengeResponseSchema.openapi("Challenge")), ...problemResponses },
});

const ListQuery = PageQuery.extend({
  licenseId: idSchema().optional(),
  productId: idSchema().optional(),
  status: z.enum(ACTIVATION_STATUSES).optional(),
});

const list = defineRoute({
  method: "get",
  path: "/v1/activations",
  operationId: "activations.list",
  policy: requireCredential,
  request: { query: ListQuery },
  responses: { 200: json(page(Activation)), ...problemResponses },
});

const deactivateLost = defineRoute({
  method: "post",
  path: "/v1/activations/{id}/deactivate",
  operationId: "activations.deactivate",
  policy: requireCredential,
  request: { params: IdParam },
  responses: { 200: json(Activation), ...problemResponses },
});

const releaseSlot = defineRoute({
  method: "post",
  path: "/v1/activations/{id}/release-slot",
  operationId: "activations.releaseSlot",
  policy: requireCredential,
  request: { params: IdParam },
  responses: { 200: json(Activation), ...problemResponses },
});

const acceptEpoch = defineRoute({
  method: "post",
  path: "/v1/activations/{id}/accept-epoch",
  operationId: "activations.acceptEpoch",
  policy: requireCredential,
  request: {
    params: IdParam,
    ...body(
      z
        .strictObject({ epoch: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER) })
        .openapi("AcceptEpochInput", { example: { epoch: 2 } }),
    ),
  },
  responses: { 200: json(Activation), ...problemResponses },
});

const OfflineUpload = z
  .strictObject({ request: z.string().min(1).max(JWS_MAX_BYTES) })
  .openapi("OfflineRequestUpload", { example: { request: REQUEST_EXAMPLE } });

const OfflineIssue = z
  .strictObject({
    request: OfflineUpload.shape.request,
    borrowSeconds: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional(),
  })
  .openapi("OfflineIssueUpload", { example: { request: REQUEST_EXAMPLE } });

const OfflineIssued = z
  .object({ activationId: z.string(), bundle: z.string(), renewAfter: z.string() })
  .openapi("OfflineIssued");

const offlineActivate = defineRoute({
  method: "post",
  path: "/v1/licenses/{id}/offline-activations",
  operationId: "activations.offlineActivate",
  policy: requireCredential,
  secrets: ["request"],
  request: { params: IdParam, ...body(OfflineIssue) },
  responses: {
    200: json(OfflineIssued, "Already active: a new document"),
    201: json(OfflineIssued, "Activated"),
    ...problemResponses,
  },
});

const offlineRefresh = defineRoute({
  method: "post",
  path: "/v1/activations/{id}/offline-refresh",
  operationId: "activations.offlineRefresh",
  policy: requireCredential,
  secrets: ["request"],
  request: { params: IdParam, ...body(OfflineIssue) },
  responses: { 200: json(OfflineIssued), ...problemResponses },
});

const offlineDeactivate = defineRoute({
  method: "post",
  path: "/v1/activations/{id}/offline-deactivations",
  operationId: "activations.offlineDeactivate",
  policy: requireCredential,
  secrets: ["request"],
  request: { params: IdParam, ...body(OfflineUpload) },
  responses: { 200: json(Activation), ...problemResponses },
});

const bundle = defineRoute({
  method: "post",
  path: "/v1/activations/{id}/bundle",
  operationId: "activations.bundle",
  policy: requireCredential,
  request: { params: IdParam },
  responses: {
    200: { description: "The bundle of the activation", content: { "text/plain": { schema: z.string() } } },
    ...problemResponses,
  },
});

export function registerRoutes(app: App) {
  app.openapi(activate, async (c) => {
    const result = await activateInstance(c.var.deps, {
      request: c.req.valid("json").request,
      host: new URL(c.req.url).hostname,
      ip: c.var.clientIp,
    });
    c.set("instance", result.caller);
    return c.json(result.body, result.isCreated ? 201 : 200);
  });
  app.openapi(refresh, async (c) =>
    c.json(
      await refreshInstance(c.var.deps, c.var.signedInstance, {
        report: c.req.valid("json"),
        ip: c.var.clientIp,
        signal: c.req.raw.signal,
      }),
      200,
    ),
  );
  app.openapi(heartbeat, async (c) =>
    c.json(
      await heartbeatInstance(c.var.deps, c.var.signedInstance, {
        report: c.req.valid("json"),
        ip: c.var.clientIp,
        signal: c.req.raw.signal,
      }),
      200,
    ),
  );
  app.openapi(deactivate, async (c) => c.json(await deactivateInstance(c.var.deps, c.var.signedInstance), 200));
  app.openapi(challenge, async (c) => c.json(await issueChallenge(c.var.deps, c.var.clientIp), 200));
  app.openapi(list, async (c) =>
    c.json(await listActivations(c.var.deps, currentPrincipal(c), c.req.valid("query")), 200),
  );
  app.openapi(deactivateLost, async (c) =>
    c.json(await deactivateLostActivation(c.var.deps, currentPrincipal(c), c.req.valid("param").id), 200),
  );
  app.openapi(releaseSlot, async (c) =>
    c.json(await releaseActivationSlot(c.var.deps, currentPrincipal(c), c.req.valid("param").id), 200),
  );
  app.openapi(acceptEpoch, async (c) =>
    c.json(
      await acceptActivationEpoch(c.var.deps, currentPrincipal(c), c.req.valid("param").id, c.req.valid("json").epoch),
      200,
    ),
  );
  app.openapi(offlineActivate, async (c) => {
    const { request, borrowSeconds } = c.req.valid("json");
    const result = await activateOffline(c.var.deps, currentPrincipal(c), c.req.valid("param").id, {
      text: request,
      borrowSeconds,
    });
    return c.json(result.body, result.isCreated ? 201 : 200);
  });
  app.openapi(offlineRefresh, async (c) => {
    const { request, borrowSeconds } = c.req.valid("json");
    return c.json(
      await refreshOffline(c.var.deps, currentPrincipal(c), c.req.valid("param").id, { text: request, borrowSeconds }),
      200,
    );
  });
  app.openapi(offlineDeactivate, async (c) =>
    c.json(
      await deactivateOffline(c.var.deps, currentPrincipal(c), c.req.valid("param").id, c.req.valid("json").request),
      200,
    ),
  );
  app.openapi(bundle, async (c) => {
    const result = await downloadBundle(c.var.deps, currentPrincipal(c), c.req.valid("param").id);
    c.header("content-disposition", `attachment; filename="${result.activationId}.mkb"`);
    return c.text(result.bundle, 200);
  });
}
