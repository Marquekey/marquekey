import { z } from "@hono/zod-openapi";
import { liveOrTestSchema } from "@marquekey/contracts/primitives";
import { AUTH_METHODS, SESSION_KINDS } from "@marquekey/db/sessions";
import { currentSession, requirePendingSession, requireSession, requireWebSession } from "../infra/authz.ts";
import type { App } from "../infra/context.ts";
import {
  body,
  defineRoute,
  IdParam,
  idSchema,
  json,
  PageQuery,
  page,
  problemResponses,
  StatusResponse,
} from "../infra/http.ts";
import { PasskeyAssertionBody } from "./sessions.schemas.ts";
import {
  createSessionPasskeyChallenge,
  listOwnSessions,
  reauthenticate,
  revokeOwnOtherSessions,
  revokeOwnSession,
  selectSessionVendor,
} from "./sessions.service.ts";

const SessionItem = z
  .object({
    id: z.string(),
    kind: z.enum(SESSION_KINDS),
    authMethod: z.enum(AUTH_METHODS),
    modeMax: liveOrTestSchema.nullable(),
    userAgent: z.string().nullable(),
    approximateIp: z.string().nullable(),
    authenticatedAt: z.string(),
    lastActiveAt: z.string(),
    isCurrent: z.boolean(),
  })
  .openapi("Session");

const list = defineRoute({
  method: "get",
  path: "/v1/sessions",
  operationId: "sessions.list",
  policy: requireSession,
  request: { query: PageQuery },
  responses: { 200: json(page(SessionItem)), ...problemResponses },
});

const revoke = defineRoute({
  method: "delete",
  path: "/v1/sessions/{id}",
  operationId: "sessions.revoke",
  policy: requireSession,
  request: { params: IdParam },
  responses: { 200: json(StatusResponse), ...problemResponses },
});

const revokeOthers = defineRoute({
  method: "post",
  path: "/v1/sessions/revoke-others",
  operationId: "sessions.revokeOthers",
  policy: requireSession,
  responses: { 200: json(z.object({ revoked: z.number().int() })), ...problemResponses },
});

const reauth = defineRoute({
  method: "post",
  path: "/v1/sessions/reauthenticate",
  operationId: "sessions.reauthenticate",
  policy: requireSession,
  secrets: ["password"],
  request: body(
    z
      .strictObject({ password: z.string().min(1).max(128).optional(), passkey: PasskeyAssertionBody.optional() })
      .openapi("ReauthenticateInput"),
  ),
  responses: { 200: json(z.object({ reauthenticatedAt: z.string() })), ...problemResponses },
});

const selectVendor = defineRoute({
  method: "post",
  path: "/v1/sessions/select-vendor",
  operationId: "sessions.selectVendor",
  policy: requireWebSession,
  request: body(
    z
      .strictObject({ membershipId: idSchema() })
      .openapi("SelectVendorInput", { example: { membershipId: "mem_01J..." } }),
  ),
  responses: { 200: json(z.object({ vendorId: z.string() }).openapi("SelectedVendor")), ...problemResponses },
});

const passkeyChallenge = defineRoute({
  method: "post",
  path: "/v1/sessions/passkey-challenge",
  operationId: "sessions.passkeyChallenge",
  policy: requirePendingSession,
  responses: { 200: json(z.object({}).passthrough().openapi("PasskeyRequestOptions")), ...problemResponses },
});

export function registerRoutes(app: App) {
  app.openapi(list, async (c) =>
    c.json(await listOwnSessions(c.var.deps, currentSession(c), c.req.valid("query")), 200),
  );
  app.openapi(revoke, async (c) =>
    c.json(await revokeOwnSession(c.var.deps, currentSession(c), c.req.valid("param").id), 200),
  );
  app.openapi(revokeOthers, async (c) => c.json(await revokeOwnOtherSessions(c.var.deps, currentSession(c)), 200));
  app.openapi(reauth, async (c) =>
    c.json(await reauthenticate(c.var.deps, currentSession(c), c.req.valid("json"), c.var.clientIp), 200),
  );
  app.openapi(selectVendor, async (c) =>
    c.json(await selectSessionVendor(c.var.deps, currentSession(c), c.req.valid("json").membershipId), 200),
  );
  app.openapi(passkeyChallenge, async (c) =>
    c.json(await createSessionPasskeyChallenge(c.var.deps, currentSession(c)), 200),
  );
}
