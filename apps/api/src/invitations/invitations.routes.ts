import { z } from "@hono/zod-openapi";
import { ROLES } from "@marquekey/platform/roles";
import { currentPrincipal, PUBLIC, requireCookieSession, requireCredential } from "../infra/authz.ts";
import type { App } from "../infra/context.ts";
import { body, defineRoute, IdParam, json, PageQuery, page, problemResponses, StatusResponse } from "../infra/http.ts";
import {
  createInvitation,
  GRANTABLE_ROLES,
  listInvitations,
  lookupInvitation,
  revokeInvitation,
} from "./invitations.service.ts";

const Invitation = z
  .object({
    id: z.string(),
    email: z.string(),
    role: z.enum(ROLES),
    status: z.enum(["pending", "accepted", "revoked", "expired"]),
    expiresAt: z.string(),
    createdAt: z.string(),
  })
  .openapi("Invitation");

const list = defineRoute({
  method: "get",
  path: "/v1/invitations",
  operationId: "invitations.list",
  policy: requireCredential,
  request: { query: PageQuery },
  responses: { 200: json(page(Invitation)), ...problemResponses },
});

const create = defineRoute({
  method: "post",
  path: "/v1/invitations",
  operationId: "invitations.create",
  policy: requireCookieSession,
  request: body(
    z
      .strictObject({ email: z.email().max(320), role: z.enum(GRANTABLE_ROLES) })
      .openapi("InvitationInput", { example: { email: "new.person@marquekey.com", role: "viewer" } }),
  ),
  responses: { 201: json(Invitation), ...problemResponses },
});

const revoke = defineRoute({
  method: "delete",
  path: "/v1/invitations/{id}",
  operationId: "invitations.revoke",
  policy: requireCredential,
  request: { params: IdParam },
  responses: { 200: json(StatusResponse), ...problemResponses },
});

const lookup = defineRoute({
  method: "post",
  path: "/v1/invitations/lookup",
  operationId: "invitations.lookup",
  policy: PUBLIC,
  secrets: ["token"],
  request: body(
    z
      .strictObject({ token: z.string().min(1).max(128) })
      .openapi("InvitationLookupInput", { example: { token: "mk_inv_example" } }),
  ),
  responses: {
    200: json(
      z
        .object({
          email: z.string(),
          role: z.enum(ROLES),
          vendorName: z.string(),
          expiresAt: z.string(),
          hasAccount: z.boolean(),
        })
        .openapi("InvitationLookup"),
    ),
    ...problemResponses,
  },
});

export function registerRoutes(app: App) {
  app.openapi(list, async (c) =>
    c.json(await listInvitations(c.var.deps, currentPrincipal(c), c.req.valid("query")), 200),
  );
  app.openapi(create, async (c) =>
    c.json(await createInvitation(c.var.deps, currentPrincipal(c), c.req.valid("json"), c.var.clientIp), 201),
  );
  app.openapi(revoke, async (c) =>
    c.json(await revokeInvitation(c.var.deps, currentPrincipal(c), c.req.valid("param").id), 200),
  );
  app.openapi(lookup, async (c) =>
    c.json(await lookupInvitation(c.var.deps, c.req.valid("json").token, c.var.clientIp), 200),
  );
}
