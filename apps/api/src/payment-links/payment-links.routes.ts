import { z } from "@hono/zod-openapi";
import type { LiveOrTest } from "@marquekey/contracts/primitives";
import { PAYMENT_LINK_STATUSES } from "@marquekey/db/payment-links";
import { CURRENCY_PATTERN, INTERVALS, isStripeCurrency } from "@marquekey/db/store-settings";
import { defineMessage } from "@marquekey/i18n";
import { SETTINGS } from "@marquekey/platform/settings";
import type { Context } from "hono";
import { getCookie } from "hono/cookie";
import { currentPrincipal, PUBLIC, requireCredential } from "../infra/authz.ts";
import type { App, AppEnv } from "../infra/context.ts";
import { siteHostOf } from "../infra/host-routing.ts";
import { body, defineRoute, IdParam, idSchema, json, PageQuery, page, problemResponses } from "../infra/http.ts";
import { sessionCookieName, storeAccessOf } from "../store-accounts/store-accounts.session.ts";
import { payPaymentLink, viewPaymentLink } from "./payment-links.pay.ts";
import {
  cancelPaymentLink,
  createPaymentLink,
  getPaymentLink,
  listPaymentLinks,
  resendPaymentLink,
} from "./payment-links.service.ts";
import { LINK_TERMS } from "./payment-links.terms.ts";

const CODE = z.string().min(1).max(64);
const AMOUNT = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);
const DESCRIPTION_MAX = 1000;
const TOKEN_MAX = 128;

const Quote = z
  .object({
    planId: z.string(),
    licenseId: z.string().nullable(),
    term: z.enum(LINK_TERMS),
    interval: z.enum(INTERVALS).nullable(),
    featuresAdd: z.array(z.string()),
    limits: z.record(z.string(), z.number().int()),
    maxActivations: z.number().int().nullable(),
    amount: z.number().int(),
    currency: z.string(),
    supportLevel: z.string(),
    description: z.string().nullable(),
  })
  .openapi("PaymentLinkQuote");

const PaymentLink = z
  .object({
    id: z.string(),
    productId: z.string(),
    customerId: z.string(),
    contactId: z.string(),
    status: z.enum(PAYMENT_LINK_STATUSES),
    quote: Quote,
    orderId: z.string().nullable(),
    expiresAt: z.string(),
    createdBy: z.string(),
    createdAt: z.string(),
  })
  .openapi("PaymentLink");

const PaymentLinkOneTimeSecret = z
  .object({ paymentLink: PaymentLink, url: z.string() })
  .openapi("PaymentLinkOneTimeSecret", {
    description: "The URL carries the token and is shown only in this response.",
  });

const PaymentLinkInput = z
  .strictObject({
    customerId: idSchema(),
    contactEmail: z.email().max(320).optional(),
    planId: idSchema(),
    licenseId: idSchema().optional(),
    term: z.enum(LINK_TERMS),
    interval: z.enum(INTERVALS).optional(),
    featuresAdd: z.array(CODE).max(500).optional(),
    limits: z.record(CODE, z.number().int().min(0).max(Number.MAX_SAFE_INTEGER)).optional(),
    maxActivations: z.number().int().min(1).optional(),
    amount: AMOUNT,
    currency: z
      .string()
      .regex(new RegExp(CURRENCY_PATTERN))
      .refine(isStripeCurrency, defineMessage("unsupported currency").id)
      .optional(),
    supportLevel: z
      .string()
      .regex(/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/)
      .optional(),
    description: z.string().trim().min(1).max(DESCRIPTION_MAX).optional(),
    expiresInDays: SETTINGS["paymentLinks.defaultTtlDays"].schema.optional(),
    sendEmail: z.boolean().optional(),
  })
  .openapi("PaymentLinkInput", {
    example: {
      customerId: "cus_01J...",
      planId: "plan_01J...",
      licenseId: "lic_01J...",
      term: "fixed",
      interval: "P1Y",
      amount: 120000,
      expiresInDays: 30,
    },
  });

const PaymentLinkQuery = PageQuery.extend({
  productId: idSchema().optional(),
  customerId: idSchema().optional(),
  status: z.enum(PAYMENT_LINK_STATUSES).optional(),
});

const TokenParam = z.object({
  token: z.string().min(1).max(TOKEN_MAX).openapi({ example: "mk_pay_..." }),
});

const PayView = z
  .object({
    status: z.enum(["open", "paid"]),
    product: z.object({ name: z.string(), slug: z.string() }),
    customerName: z.string(),
    recipient: z.string(),
    isSignedIn: z.boolean(),
    isRecipient: z.boolean().nullable(),
    expiresAt: z.string(),
    quote: z.object({
      planName: z.string(),
      term: z.enum(LINK_TERMS),
      interval: z.enum(INTERVALS).nullable(),
      amount: z.number().int(),
      currency: z.string(),
      maxActivations: z.number().int().nullable(),
      description: z.string().nullable(),
      isRenewal: z.boolean(),
    }),
  })
  .openapi("StorePaymentLink");

const PayResult = z
  .object({ status: z.enum(["checkout", "paid"]), url: z.string().optional() })
  .openapi("StorePaymentLinkCheckout");

const create = defineRoute({
  method: "post",
  path: "/v1/payment-links",
  operationId: "paymentLinks.create",
  policy: requireCredential,
  secrets: ["url"],
  request: body(PaymentLinkInput),
  responses: { 201: json(PaymentLinkOneTimeSecret, "Created"), ...problemResponses },
});

const list = defineRoute({
  method: "get",
  path: "/v1/payment-links",
  operationId: "paymentLinks.list",
  policy: requireCredential,
  request: { query: PaymentLinkQuery },
  responses: { 200: json(page(PaymentLink)), ...problemResponses },
});

const get = defineRoute({
  method: "get",
  path: "/v1/payment-links/{id}",
  operationId: "paymentLinks.get",
  policy: requireCredential,
  request: { params: IdParam },
  responses: { 200: json(PaymentLink), ...problemResponses },
});

const cancel = defineRoute({
  method: "post",
  path: "/v1/payment-links/{id}/cancel",
  operationId: "paymentLinks.cancel",
  policy: requireCredential,
  request: { params: IdParam },
  responses: { 200: json(PaymentLink), ...problemResponses },
});

const resend = defineRoute({
  method: "post",
  path: "/v1/payment-links/{id}/resend",
  operationId: "paymentLinks.resend",
  policy: requireCredential,
  secrets: ["url"],
  request: { params: IdParam },
  responses: { 200: json(PaymentLinkOneTimeSecret), ...problemResponses },
});

const view = defineRoute({
  method: "get",
  path: "/v1/store/pay/{token}",
  operationId: "storePaymentLinks.get",
  policy: PUBLIC,
  request: { params: TokenParam },
  responses: { 200: json(PayView), ...problemResponses },
});

const pay = defineRoute({
  method: "post",
  path: "/v1/store/pay/{token}",
  operationId: "storePaymentLinks.pay",
  policy: PUBLIC,
  request: { params: TokenParam },
  responses: { 200: json(PayResult), ...problemResponses },
});

function payRequest(c: Context<AppEnv>, token: string) {
  return {
    hostname: siteHostOf(c),
    access: storeAccessOf(c),
    cookieOf: (mode: LiveOrTest) => getCookie(c, sessionCookieName(mode)),
    token,
    origin: c.req.header("origin"),
  };
}

export function registerRoutes(app: App) {
  app.openapi(create, async (c) => {
    return c.json(await createPaymentLink(c.var.deps, currentPrincipal(c), c.req.valid("json")), 201);
  });
  app.openapi(list, async (c) => {
    return c.json(await listPaymentLinks(c.var.deps, currentPrincipal(c), c.req.valid("query")), 200);
  });
  app.openapi(get, async (c) => {
    return c.json(await getPaymentLink(c.var.deps, currentPrincipal(c), c.req.valid("param").id), 200);
  });
  app.openapi(cancel, async (c) => {
    return c.json(await cancelPaymentLink(c.var.deps, currentPrincipal(c), c.req.valid("param").id), 200);
  });
  app.openapi(resend, async (c) => {
    return c.json(await resendPaymentLink(c.var.deps, currentPrincipal(c), c.req.valid("param").id), 200);
  });
  app.openapi(view, async (c) => {
    return c.json(await viewPaymentLink(c.var.deps, payRequest(c, c.req.valid("param").token)), 200);
  });
  app.openapi(pay, async (c) => {
    return c.json(await payPaymentLink(c.var.deps, payRequest(c, c.req.valid("param").token)), 200);
  });
}
