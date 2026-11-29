import { z } from "@hono/zod-openapi";
import { activateResponseSchema, activationLinkRedeemBodySchema } from "@marquekey/contracts/instance";
import type { LiveOrTest } from "@marquekey/contracts/primitives";
import type { Context } from "hono";
import { getCookie } from "hono/cookie";
import { currentPrincipal, PUBLIC, requireCredential } from "../infra/authz.ts";
import type { App, AppEnv } from "../infra/context.ts";
import { siteHostOf } from "../infra/host-routing.ts";
import { defineRoute, IdParam, instanceBody, json, problemResponses } from "../infra/http.ts";
import type { PortalRequest } from "../portal/portal.service.ts";
import { sessionCookieName, storeAccessOf } from "../store-accounts/store-accounts.session.ts";
import { redeemActivationCode } from "./activation-links.redeem.ts";
import {
  activationLinkPage,
  createActivationLink,
  createOrderActivationLink,
  createPortalActivationLink,
} from "./activation-links.service.ts";

const REQUEST_EXAMPLE = "eyJhbGciOiJFZERTQSIsInR5cCI6ImFjdGl2YXRpb24tcmVxdWVzdCtqd3QifQ.e30.c2lnbmF0dXJl";
const SECRETS = ["url", "code"] as const;

const ActivationLinkOneTimeSecret = z
  .object({ id: z.string(), licenseId: z.string(), url: z.string(), code: z.string(), expiresAt: z.string() })
  .openapi("ActivationLinkOneTimeSecret", {
    description: "The URL and the code are shown only in this response; the code works once until expiresAt.",
  });

const ActivationLinkPage = z
  .object({
    code: z.string(),
    product: z.object({ slug: z.string(), name: z.string() }),
    planName: z.string(),
    expiresAt: z.string(),
    deepLink: z.string().nullable(),
  })
  .openapi("ActivationLinkPage");

const create = defineRoute({
  method: "post",
  path: "/v1/licenses/{id}/activation-links",
  operationId: "activationLinks.create",
  policy: requireCredential,
  secrets: SECRETS,
  description:
    "Creates a single use activation link for the license: the instance opens the URL or types the code on its license screen. It expires after the activationLinks.ttlMinutes setting.",
  request: { params: IdParam },
  responses: { 201: json(ActivationLinkOneTimeSecret), ...problemResponses },
});

const createInPortal = defineRoute({
  method: "post",
  path: "/v1/portal/licenses/{id}/activation-links",
  operationId: "portal.createActivationLink",
  policy: PUBLIC,
  secrets: SECRETS,
  description: "A manager contact of the customer creates a single use activation link for the license.",
  request: { params: IdParam },
  responses: { 201: json(ActivationLinkOneTimeSecret), ...problemResponses },
});

const createForOrder = defineRoute({
  method: "post",
  path: "/v1/store/orders/{id}/activation-links",
  operationId: "store.createOrderActivationLink",
  policy: PUBLIC,
  secrets: SECRETS,
  description:
    "The buyer of a paid order placed from an instance creates a single use activation link for the license of that order, whatever their portal role. Any other order, or an order of someone else, answers 404 not_found.",
  request: { params: IdParam },
  responses: { 201: json(ActivationLinkOneTimeSecret), ...problemResponses },
});

const page = defineRoute({
  method: "get",
  path: "/v1/portal/activation-links/{code}",
  operationId: "portal.activationLink",
  policy: PUBLIC,
  description:
    "What the activation page shows for a code: the product, the plan and the deep link of the product. 422 activation_code_invalid for a code that does not exist, expired or was used.",
  request: { params: z.object({ code: z.string().min(1).max(32).openapi({ example: "ABCD-EFGH" }) }) },
  responses: { 200: json(ActivationLinkPage), ...problemResponses },
});

const redeem = defineRoute({
  method: "post",
  path: "/v1/instance/activation-links/redeem",
  operationId: "instance.redeemActivationCode",
  policy: PUBLIC,
  tags: ["instance"],
  description:
    "Activates the instance with an activation-request+jwt that carries alc, the hash of the activation code, like activate. 422 activation_code_invalid for a code that does not exist, expired or was used; a rejected redeem does not use the code.",
  request: {
    ...instanceBody(activationLinkRedeemBodySchema.openapi("RedeemInput", { example: { request: REQUEST_EXAMPLE } })),
  },
  responses: {
    200: json(activateResponseSchema.openapi("Redeemed"), "Already active: a new document"),
    201: json(activateResponseSchema.openapi("RedeemActivated"), "Activated"),
    ...problemResponses,
  },
});

function portalRequest(c: Context<AppEnv>): PortalRequest {
  return {
    hostname: siteHostOf(c),
    access: storeAccessOf(c),
    cookieOf: (mode: LiveOrTest) => getCookie(c, sessionCookieName(mode)),
    origin: c.req.header("origin") ?? "",
  };
}

export function registerRoutes(app: App) {
  app.openapi(create, async (c) =>
    c.json(await createActivationLink(c.var.deps, currentPrincipal(c), c.req.valid("param").id), 201),
  );
  app.openapi(createInPortal, async (c) =>
    c.json(await createPortalActivationLink(c.var.deps, portalRequest(c), c.req.valid("param").id), 201),
  );
  app.openapi(createForOrder, async (c) =>
    c.json(await createOrderActivationLink(c.var.deps, portalRequest(c), c.req.valid("param").id), 201),
  );
  app.openapi(page, async (c) =>
    c.json(
      await activationLinkPage(c.var.deps, {
        hostname: siteHostOf(c),
        access: storeAccessOf(c),
        code: c.req.valid("param").code,
        ip: c.var.clientIp,
      }),
      200,
    ),
  );
  app.openapi(redeem, async (c) => {
    const result = await redeemActivationCode(c.var.deps, {
      request: c.req.valid("json").request,
      host: new URL(c.req.url).hostname,
      ip: c.var.clientIp,
    });
    c.set("instance", result.caller);
    return c.json(result.body, result.isCreated ? 201 : 200);
  });
}
