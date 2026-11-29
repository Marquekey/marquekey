import { z } from "@hono/zod-openapi";
import { ROLES } from "@marquekey/platform/roles";
import {
  currentPrincipal,
  currentSession,
  optionalSession,
  requireCookieSession,
  requireCredential,
  requireOperator,
} from "../infra/authz.ts";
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
import { GRANTABLE_ROLES } from "../invitations/invitations.service.ts";
import {
  acceptInvitation,
  listUsers,
  removeUser,
  transferOperator,
  transferOwnership,
  updateUserRole,
} from "./members.service.ts";

const VendorUser = z
  .object({
    id: z.string(),
    userId: z.string(),
    email: z.string(),
    name: z.string(),
    role: z.enum(ROLES),
    twoFactorEnabled: z.boolean(),
    hasPasskey: z.boolean(),
    isInstanceOperator: z.boolean(),
    createdAt: z.string(),
  })
  .openapi("VendorUser");

const list = defineRoute({
  method: "get",
  path: "/v1/users",
  operationId: "users.list",
  policy: requireCredential,
  request: { query: PageQuery },
  responses: { 200: json(page(VendorUser)), ...problemResponses },
});

const update = defineRoute({
  method: "patch",
  path: "/v1/users/{id}",
  operationId: "users.update",
  policy: requireCookieSession,
  request: {
    params: IdParam,
    ...body(
      z.strictObject({ role: z.enum(GRANTABLE_ROLES) }).openapi("VendorUserInput", { example: { role: "viewer" } }),
    ),
  },
  responses: { 200: json(VendorUser), ...problemResponses },
});

const remove = defineRoute({
  method: "delete",
  path: "/v1/users/{id}",
  operationId: "users.remove",
  policy: requireCookieSession,
  request: { params: IdParam },
  responses: { 200: json(StatusResponse), ...problemResponses },
});

const transfer = defineRoute({
  method: "post",
  path: "/v1/users/{id}/transfer-ownership",
  operationId: "users.transferOwnership",
  policy: requireCookieSession,
  request: { params: IdParam },
  responses: { 200: json(VendorUser), ...problemResponses },
});

const accept = defineRoute({
  method: "post",
  path: "/v1/invitations/accept",
  operationId: "invitations.accept",
  policy: optionalSession,
  secrets: ["token", "password"],
  request: body(
    z
      .strictObject({
        token: z.string().min(1).max(128),
        name: z.string().trim().min(1).max(100).optional(),
        password: z.string().min(1).max(128).optional(),
      })
      .openapi("InvitationAcceptInput", {
        example: { token: "mk_inv_example", name: "New Person", password: "correct horse battery" },
      }),
  ),
  responses: {
    200: json(
      z
        .object({ userId: z.string(), email: z.string(), vendorId: z.string(), role: z.enum(ROLES) })
        .openapi("InvitationAccepted"),
    ),
    ...problemResponses,
  },
});

const operator = defineRoute({
  method: "post",
  path: "/v1/operator",
  operationId: "operator.transfer",
  policy: requireOperator,
  request: body(
    z.strictObject({ userId: idSchema() }).openapi("OperatorTransferInput", { example: { userId: "usr_example" } }),
  ),
  responses: { 200: json(StatusResponse), ...problemResponses },
});

export function registerRoutes(app: App) {
  app.openapi(list, async (c) => c.json(await listUsers(c.var.deps, currentPrincipal(c), c.req.valid("query")), 200));
  app.openapi(update, async (c) =>
    c.json(
      await updateUserRole(c.var.deps, currentPrincipal(c), c.req.valid("param").id, c.req.valid("json").role),
      200,
    ),
  );
  app.openapi(remove, async (c) =>
    c.json(await removeUser(c.var.deps, currentPrincipal(c), c.req.valid("param").id), 200),
  );
  app.openapi(transfer, async (c) =>
    c.json(await transferOwnership(c.var.deps, currentPrincipal(c), c.req.valid("param").id), 200),
  );
  app.openapi(accept, async (c) =>
    c.json(await acceptInvitation(c.var.deps, c.var.session ?? null, c.req.valid("json")), 200),
  );
  app.openapi(operator, async (c) =>
    c.json(await transferOperator(c.var.deps, currentSession(c), c.req.valid("json").userId), 200),
  );
}
