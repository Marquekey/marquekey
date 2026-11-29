import { z } from "@hono/zod-openapi";
import { jktSchema } from "@marquekey/contracts/primitives";
import { SALES_CONTACT_STATUSES } from "@marquekey/db/sales-contacts";
import { currentPrincipal, PUBLIC, requireCredential } from "../infra/authz.ts";
import type { App } from "../infra/context.ts";
import { requestedModeOf, siteHostOf } from "../infra/host-routing.ts";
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
import { anonymizeSalesContact, listSalesContacts, setSalesContactStatus } from "./sales-contacts.manage.ts";
import { requestSalesContact } from "./sales-contacts.service.ts";

const NAME_MAX = 200;
const EMAIL_MAX = 320;
const MESSAGE_MAX = 5000;
const PLAN_MAX = 64;
const HONEYPOT_MAX = 500;

const SalesContactInput = z
  .strictObject({
    name: z.string().trim().min(1).max(NAME_MAX).openapi({ example: "Ada Lovelace" }),
    email: z.email().max(EMAIL_MAX).openapi({ example: "ada@marquekey.com" }),
    company: z.string().trim().max(NAME_MAX).optional(),
    message: z.string().trim().max(MESSAGE_MAX).optional(),
    planHint: z.string().trim().max(PLAN_MAX).optional(),
    instance: jktSchema.optional(),
    website: z.string().max(HONEYPOT_MAX).optional(),
  })
  .openapi("SalesContactInput", {
    example: {
      name: "Ada Lovelace",
      email: "ada@marquekey.com",
      company: "Globex",
      planHint: "business",
    },
  });

const SalesContactReceived = z.object({ received: z.literal(true) }).openapi("SalesContactReceived");

const create = defineRoute({
  method: "post",
  path: "/v1/public/products/{slug}/sales-contacts",
  operationId: "salesContacts.create",
  policy: PUBLIC,
  request: {
    params: z.object({ slug: z.string().min(1).max(63).openapi({ example: "my-product" }) }),
    ...body(SalesContactInput),
  },
  responses: { 202: json(SalesContactReceived), ...problemResponses },
});

const SalesContact = z
  .object({
    id: z.string(),
    productId: z.string(),
    name: z.string(),
    email: z.string(),
    company: z.string().nullable(),
    message: z.string().nullable(),
    planHint: z.string().nullable(),
    instance: z.string().nullable(),
    status: z.enum(SALES_CONTACT_STATUSES),
    anonymizedAt: z.string().nullable(),
    createdAt: z.string(),
  })
  .openapi("SalesContact");

const list = defineRoute({
  method: "get",
  path: "/v1/sales-contacts",
  operationId: "salesContacts.list",
  policy: requireCredential,
  request: {
    query: PageQuery.extend({ productId: idSchema().optional(), status: z.enum(SALES_CONTACT_STATUSES).optional() }),
  },
  responses: { 200: json(page(SalesContact)), ...problemResponses },
});

const update = defineRoute({
  method: "patch",
  path: "/v1/sales-contacts/{id}",
  operationId: "salesContacts.update",
  policy: requireCredential,
  request: {
    params: IdParam,
    ...body(
      z.strictObject({ status: z.enum(SALES_CONTACT_STATUSES) }).openapi("SalesContactUpdate", {
        example: { status: "handled" },
      }),
    ),
  },
  responses: { 200: json(SalesContact), ...problemResponses },
});

const remove = defineRoute({
  method: "delete",
  path: "/v1/sales-contacts/{id}",
  operationId: "salesContacts.delete",
  policy: requireCredential,
  description:
    "Anonymizes the request at the written request of its author: name, email, company, message and plan are erased; the row stays for the counts.",
  request: { params: IdParam },
  responses: { 200: json(StatusResponse), ...problemResponses },
});

export function registerRoutes(app: App) {
  app.openapi(list, async (c) =>
    c.json(await listSalesContacts(c.var.deps, currentPrincipal(c), c.req.valid("query")), 200),
  );
  app.openapi(update, async (c) =>
    c.json(
      await setSalesContactStatus(c.var.deps, currentPrincipal(c), c.req.valid("param").id, c.req.valid("json").status),
      200,
    ),
  );
  app.openapi(remove, async (c) =>
    c.json(await anonymizeSalesContact(c.var.deps, currentPrincipal(c), c.req.valid("param").id), 200),
  );

  app.openapi(create, async (c) => {
    const url = new URL(c.req.url);
    await requestSalesContact(
      c.var.deps,
      {
        host: url.host,
        hostname: siteHostOf(c),
        slug: c.req.valid("param").slug,
        mode: requestedModeOf(c),
        ip: c.var.clientIp,
      },
      c.req.valid("json"),
    );
    return c.json({ received: true as const }, 202);
  });
}
