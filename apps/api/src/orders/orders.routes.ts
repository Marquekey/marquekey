import { z } from "@hono/zod-openapi";
import { jktSchema, type LiveOrTest } from "@marquekey/contracts/primitives";
import { ORDER_KINDS, ORDER_STATUSES } from "@marquekey/db/orders";
import type { Context } from "hono";
import { getCookie } from "hono/cookie";
import { PUBLIC } from "../infra/authz.ts";
import type { App, AppEnv } from "../infra/context.ts";
import { siteHostOf } from "../infra/host-routing.ts";
import { body, defineRoute, IdParam, idSchema, json, problemResponses } from "../infra/http.ts";
import { QuoteFields } from "../store/store.schemas.ts";
import { sessionCookieName, storeAccessOf } from "../store-accounts/store-accounts.session.ts";
import { type CheckoutInput, startCheckout } from "./orders.checkout.ts";
import { startProviderCheckout } from "./orders.provider.ts";
import { getStoreOrder } from "./orders.service.ts";

const CheckoutInputSchema = z
  .strictObject({
    ...QuoteFields,
    targetLicenseId: idSchema().optional(),
    instance: jktSchema.optional(),
    customerId: idSchema().optional(),
    companyName: z.string().trim().min(1).max(200).optional(),
  })
  .openapi("StoreCheckoutInput", {
    example: {
      storePlanId: "spl_01J...",
      interval: "P1Y",
      instances: 1,
      addons: [],
      offline: false,
      customerId: "cus_01J...",
      targetLicenseId: "lic_01J...",
    },
  });

const Checkout = z.object({ orderId: z.string(), url: z.string(), expiresAt: z.string() }).openapi("StoreCheckout");

const StoreOrder = z
  .object({
    id: z.string(),
    kind: z.enum(ORDER_KINDS),
    status: z.enum(ORDER_STATUSES),
    amount: z.number().int(),
    currency: z.string(),
    licenseId: z.string().nullable(),
    instance: z.string().nullable().openapi({
      description: "The key thumbprint of the instance that sent the buyer, when the order creates a license for it",
    }),
    createdAt: z.string(),
    paidAt: z.string().nullable(),
  })
  .openapi("StoreOrder");

const checkout = defineRoute({
  method: "post",
  path: "/v1/store/{slug}/checkout",
  operationId: "store.checkout",
  policy: PUBLIC,
  request: {
    params: z.object({ slug: z.string().min(1).max(63).openapi({ example: "my-product" }) }),
    ...body(CheckoutInputSchema),
  },
  responses: { 200: json(Checkout), ...problemResponses },
});

const ProviderCheckoutInputSchema = z
  .strictObject({
    mappingId: idSchema(),
    targetLicenseId: idSchema().optional(),
    instance: jktSchema.optional(),
    customerId: idSchema().optional(),
    companyName: z.string().trim().min(1).max(200).optional(),
  })
  .openapi("StoreProviderCheckoutInput", {
    example: { mappingId: "ppm_01J...", targetLicenseId: "lic_01J...", customerId: "cus_01J..." },
  });

const ProviderCheckout = z.object({ orderId: z.string().nullable(), url: z.string() }).openapi("StoreProviderCheckout");

const providerCheckout = defineRoute({
  method: "post",
  path: "/v1/store/{slug}/provider-checkout",
  operationId: "store.providerCheckout",
  policy: PUBLIC,
  description:
    "Returns the checkout URL of an external payment source. With a license or an instance it keeps a pending order and tags the URL with an opaque token; without them the URL is returned as loaded.",
  request: {
    params: z.object({ slug: z.string().min(1).max(63).openapi({ example: "my-product" }) }),
    ...body(ProviderCheckoutInputSchema),
  },
  responses: { 200: json(ProviderCheckout), ...problemResponses },
});

const order = defineRoute({
  method: "get",
  path: "/v1/store/orders/{id}",
  operationId: "store.order",
  policy: PUBLIC,
  request: { params: IdParam },
  responses: { 200: json(StoreOrder), ...problemResponses },
});

function storeRequest(c: Context<AppEnv>) {
  return {
    hostname: siteHostOf(c),
    access: storeAccessOf(c),
    cookieOf: (mode: LiveOrTest) => getCookie(c, sessionCookieName(mode)),
  };
}

export function registerRoutes(app: App) {
  app.openapi(checkout, async (c) => {
    const request = { ...storeRequest(c), slug: c.req.valid("param").slug, origin: c.req.header("origin") };
    return c.json(await startCheckout(c.var.deps, request, c.req.valid("json") as CheckoutInput), 200);
  });
  app.openapi(providerCheckout, async (c) => {
    const request = {
      ...storeRequest(c),
      slug: c.req.valid("param").slug,
      origin: c.req.header("origin"),
      ip: c.var.clientIp,
    };
    return c.json(await startProviderCheckout(c.var.deps, request, c.req.valid("json")), 200);
  });
  app.openapi(order, async (c) => {
    return c.json(await getStoreOrder(c.var.deps, storeRequest(c), c.req.valid("param").id), 200);
  });
}
