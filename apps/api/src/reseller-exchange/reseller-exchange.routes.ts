import { z } from "@hono/zod-openapi";
import { currentPrincipal, requireCookieSession } from "../infra/authz.ts";
import type { App } from "../infra/context.ts";
import { body, defineRoute, IdParam, json, problemResponses } from "../infra/http.ts";
import { requireExchangeToken } from "./reseller-exchange.policies.ts";
import { exchangeCertificate } from "./reseller-exchange.serve.ts";
import { configureExchange, getExchange, syncExchange } from "./reseller-exchange.service.ts";

const ExchangeCertificate = z
  .object({
    resellerId: z.string(),
    productId: z.string(),
    mode: z.string(),
    kid: z.string(),
    certificate: z.string(),
    nbf: z.string(),
    exp: z.string(),
    certificates: z.array(
      z.object({
        rootKid: z.string(),
        minVersion: z.string().nullable(),
        certificate: z.string(),
        exp: z.string(),
      }),
    ),
  })
  .openapi("ExchangeCertificate", {
    description:
      "The certificates of a reseller with its own server, one per active root, read with its exchange token",
  });

const Exchange = z
  .object({
    productId: z.string(),
    mode: z.string(),
    url: z.string(),
    resellerId: z.string().nullable(),
    lastSyncedAt: z.string().nullable(),
    lastError: z.string().nullable(),
  })
  .openapi("ResellerExchange");

const ExchangeInput = z
  .strictObject({ url: z.string().min(1).max(300), token: z.string().min(1).max(128) })
  .openapi("ResellerExchangeInput", {
    example: { url: "https://licenses.vendor.example", token: "mk_rsx_<43 characters>" },
  });

const certificate = defineRoute({
  method: "get",
  path: "/v1/reseller-exchange/certificate",
  operationId: "resellerExchange.certificate",
  policy: requireExchangeToken,
  responses: { 200: json(ExchangeCertificate), ...problemResponses },
});

const get = defineRoute({
  method: "get",
  path: "/v1/products/{id}/reseller-exchange",
  operationId: "resellerExchange.get",
  policy: requireCookieSession,
  request: { params: IdParam },
  responses: { 200: json(Exchange), ...problemResponses },
});

const configure = defineRoute({
  method: "put",
  path: "/v1/products/{id}/reseller-exchange",
  operationId: "resellerExchange.configure",
  policy: requireCookieSession,
  secrets: ["token"],
  request: { params: IdParam, ...body(ExchangeInput) },
  responses: { 200: json(Exchange), ...problemResponses },
});

const sync = defineRoute({
  method: "post",
  path: "/v1/products/{id}/reseller-exchange/sync",
  operationId: "resellerExchange.sync",
  policy: requireCookieSession,
  request: { params: IdParam },
  responses: { 200: json(Exchange.extend({ installed: z.boolean() })), ...problemResponses },
});

export function registerRoutes(app: App) {
  app.openapi(certificate, async (c) => c.json(await exchangeCertificate(c.var.deps, c.var.exchangeReseller), 200));
  app.openapi(get, async (c) =>
    c.json(await getExchange(c.var.deps, currentPrincipal(c), c.req.valid("param").id), 200),
  );
  app.openapi(configure, async (c) =>
    c.json(await configureExchange(c.var.deps, currentPrincipal(c), c.req.valid("param").id, c.req.valid("json")), 200),
  );
  app.openapi(sync, async (c) =>
    c.json(await syncExchange(c.var.deps, currentPrincipal(c), c.req.valid("param").id), 200),
  );
}
