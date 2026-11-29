import {
  currentPrincipal,
  currentSession,
  PUBLIC,
  requireAnyCredential,
  requireCookieSession,
  requireSession,
} from "../infra/authz.ts";
import type { App } from "../infra/context.ts";
import { body, defineRoute, IdParam, json, problemResponses, StatusResponse } from "../infra/http.ts";
import {
  approveCliLogin,
  cliLoginSecretOf,
  confirmCliReauth,
  denyCliLogin,
  denyCliReauth,
  getCliReauth,
  lookUpCliLogin,
  redeemCliLogin,
  requestCliReauth,
  startCliLogin,
} from "./cli.login.ts";
import {
  ClientReportSchema,
  CliInfoSchema,
  CliLoginStartSchema,
  CliLoginTokenSchema,
  CliLoginViewSchema,
  CliReauthRequestSchema,
  CliUpdateSchema,
  CurrentCredentialSchema,
  UserCodeSchema,
} from "./cli.schemas.ts";
import { describeCli, describeCredential, findCliUpdate, signOutCredential } from "./cli.service.ts";

const info = defineRoute({
  method: "get",
  path: "/v1/cli",
  operationId: "cli.get",
  policy: PUBLIC,
  responses: { 200: json(CliInfoSchema), ...problemResponses },
});

const update = defineRoute({
  method: "get",
  path: "/v1/cli/update",
  operationId: "cli.getUpdate",
  policy: requireAnyCredential,
  responses: { 200: json(CliUpdateSchema), ...problemResponses },
});

const current = defineRoute({
  method: "get",
  path: "/v1/credentials/current",
  operationId: "credentials.getCurrent",
  policy: requireAnyCredential,
  responses: { 200: json(CurrentCredentialSchema), ...problemResponses },
});

const signOut = defineRoute({
  method: "delete",
  path: "/v1/credentials/current",
  operationId: "credentials.deleteCurrent",
  policy: requireAnyCredential,
  responses: { 200: json(StatusResponse), ...problemResponses },
});

const start = defineRoute({
  method: "post",
  path: "/v1/cli-logins",
  operationId: "cliLogins.create",
  policy: PUBLIC,
  request: body(ClientReportSchema),
  responses: { 201: json(CliLoginStartSchema), ...problemResponses },
});

const redeem = defineRoute({
  method: "post",
  path: "/v1/cli-logins/token",
  operationId: "cliLogins.redeem",
  policy: PUBLIC,
  secrets: ["token"],
  responses: { 200: json(CliLoginTokenSchema), ...problemResponses },
});

const lookup = defineRoute({
  method: "post",
  path: "/v1/cli-logins/lookup",
  operationId: "cliLogins.lookup",
  policy: requireCookieSession,
  request: body(UserCodeSchema),
  responses: { 200: json(CliLoginViewSchema), ...problemResponses },
});

const approve = defineRoute({
  method: "post",
  path: "/v1/cli-logins/approve",
  operationId: "cliLogins.approve",
  policy: requireCookieSession,
  request: body(UserCodeSchema),
  responses: { 200: json(StatusResponse), ...problemResponses },
});

const deny = defineRoute({
  method: "post",
  path: "/v1/cli-logins/deny",
  operationId: "cliLogins.deny",
  policy: requireCookieSession,
  request: body(UserCodeSchema),
  responses: { 200: json(StatusResponse), ...problemResponses },
});

const requestReauth = defineRoute({
  method: "post",
  path: "/v1/credentials/current/reauth-requests",
  operationId: "credentials.requestReauth",
  policy: requireSession,
  responses: { 201: json(CliReauthRequestSchema), ...problemResponses },
});

const getReauth = defineRoute({
  method: "get",
  path: "/v1/cli-logins/{id}",
  operationId: "cliLogins.get",
  policy: requireCookieSession,
  request: { params: IdParam },
  responses: { 200: json(CliLoginViewSchema), ...problemResponses },
});

const confirmReauth = defineRoute({
  method: "post",
  path: "/v1/cli-logins/{id}/confirm",
  operationId: "cliLogins.confirm",
  policy: requireCookieSession,
  request: { params: IdParam },
  responses: { 200: json(StatusResponse), ...problemResponses },
});

const denyReauth = defineRoute({
  method: "post",
  path: "/v1/cli-logins/{id}/deny",
  operationId: "cliLogins.denyReauth",
  policy: requireCookieSession,
  request: { params: IdParam },
  responses: { 200: json(StatusResponse), ...problemResponses },
});

export function registerRoutes(app: App) {
  app.openapi(info, (c) => c.json(describeCli(), 200));
  app.openapi(update, (c) => c.json(findCliUpdate(c.var.deps), 200));
  app.openapi(current, async (c) => c.json(await describeCredential(c.var.deps, currentPrincipal(c)), 200));
  app.openapi(signOut, async (c) => c.json(await signOutCredential(c.var.deps, currentPrincipal(c)), 200));
  app.openapi(start, async (c) =>
    c.json(
      await startCliLogin(c.var.deps, cliLoginSecretOf(c.req.raw.headers), c.req.valid("json"), c.var.clientIp),
      201,
    ),
  );
  app.openapi(redeem, async (c) =>
    c.json(await redeemCliLogin(c.var.deps, cliLoginSecretOf(c.req.raw.headers), c.var.clientIp), 200),
  );
  app.openapi(lookup, async (c) =>
    c.json(await lookUpCliLogin(c.var.deps, currentPrincipal(c), c.req.valid("json").userCode, c.var.clientIp), 200),
  );
  app.openapi(approve, async (c) =>
    c.json(await approveCliLogin(c.var.deps, currentPrincipal(c), c.req.valid("json").userCode), 200),
  );
  app.openapi(deny, async (c) =>
    c.json(await denyCliLogin(c.var.deps, currentPrincipal(c), c.req.valid("json").userCode), 200),
  );
  app.openapi(requestReauth, async (c) =>
    c.json(await requestCliReauth(c.var.deps, currentSession(c), c.var.clientIp), 201),
  );
  app.openapi(getReauth, async (c) =>
    c.json(await getCliReauth(c.var.deps, currentPrincipal(c), c.req.valid("param").id, c.var.clientIp), 200),
  );
  app.openapi(confirmReauth, async (c) =>
    c.json(await confirmCliReauth(c.var.deps, currentPrincipal(c), c.req.valid("param").id), 200),
  );
  app.openapi(denyReauth, async (c) =>
    c.json(await denyCliReauth(c.var.deps, currentPrincipal(c), c.req.valid("param").id), 200),
  );
}
