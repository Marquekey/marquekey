import { z } from "@hono/zod-openapi";
import { currentPrincipal, requireCookieSession, requireCredential } from "../infra/authz.ts";
import type { App } from "../infra/context.ts";
import { body, defineRoute, json, PageQuery, page, problemResponses } from "../infra/http.ts";
import { installCertificate } from "./trust.certificates.ts";
import { listIssuers, renewIssuer, rotateIssuer } from "./trust.issuers.ts";
import { revokeIssuer } from "./trust.revocations.ts";
import { IssuerKey, JWS_MAX_BYTES, KidParam, ModeParams } from "./trust.schemas.ts";

const IssuerChange = z
  .object({ issuer: IssuerKey, request: z.string().nullable() })
  .openapi("IssuerChange", { description: "request is the issuer-request+jwt to sign in the root app (chain mode)" });

const Revoked = z
  .object({
    revokedKid: z.string(),
    activeKid: z.string().nullable(),
    seq: z.number().int().nullable(),
    revocationPending: z.boolean(),
  })
  .openapi("IssuerRevoked");

const list = defineRoute({
  method: "get",
  path: "/v1/products/{id}/modes/{mode}/issuers",
  operationId: "issuers.list",
  policy: requireCredential,
  request: { params: ModeParams, query: PageQuery },
  responses: { 200: json(page(IssuerKey)), ...problemResponses },
});

const rotate = defineRoute({
  method: "post",
  path: "/v1/products/{id}/modes/{mode}/issuers/rotate",
  operationId: "issuers.rotate",
  policy: requireCookieSession,
  request: { params: ModeParams },
  responses: { 200: json(IssuerChange), ...problemResponses },
});

const renew = defineRoute({
  method: "post",
  path: "/v1/issuers/{kid}/renew",
  operationId: "issuers.renew",
  policy: requireCookieSession,
  request: { params: KidParam },
  responses: { 200: json(IssuerChange), ...problemResponses },
});

const revoke = defineRoute({
  method: "post",
  path: "/v1/issuers/{kid}/revoke",
  operationId: "issuers.revoke",
  policy: requireCookieSession,
  request: { params: KidParam },
  responses: { 200: json(Revoked), ...problemResponses },
});

const certificate = defineRoute({
  method: "post",
  path: "/v1/issuers/{kid}/certificate",
  operationId: "issuers.installCertificate",
  policy: requireCookieSession,
  request: {
    params: KidParam,
    ...body(
      z
        .strictObject({ certificate: z.string().min(1).max(JWS_MAX_BYTES) })
        .openapi("IssuerCertificateInput", { example: { certificate: "<issuer+jwt signed by the root app>" } }),
    ),
  },
  responses: { 200: json(IssuerKey), ...problemResponses },
});

export function registerRoutes(app: App) {
  app.openapi(list, async (c) => {
    const { id, mode } = c.req.valid("param");
    return c.json(await listIssuers(c.var.deps, currentPrincipal(c), id, mode, c.req.valid("query")), 200);
  });
  app.openapi(rotate, async (c) => {
    const { id, mode } = c.req.valid("param");
    return c.json(await rotateIssuer(c.var.deps, currentPrincipal(c), id, mode), 200);
  });
  app.openapi(renew, async (c) =>
    c.json(await renewIssuer(c.var.deps, currentPrincipal(c), c.req.valid("param").kid), 200),
  );
  app.openapi(revoke, async (c) =>
    c.json(await revokeIssuer(c.var.deps, currentPrincipal(c), c.req.valid("param").kid), 200),
  );
  app.openapi(certificate, async (c) =>
    c.json(
      await installCertificate(
        c.var.deps,
        currentPrincipal(c),
        c.req.valid("param").kid,
        c.req.valid("json").certificate,
      ),
      200,
    ),
  );
}
