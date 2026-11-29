import { z } from "@hono/zod-openapi";
import { EMAIL_STATUSES } from "@marquekey/db/emails";
import { currentPrincipal, requireCredential } from "../infra/authz.ts";
import type { App } from "../infra/context.ts";
import { body, defineRoute, IdParam, json, PageQuery, page, problemResponses } from "../infra/http.ts";
import {
  checkSenderDns,
  getOutbox,
  getSender,
  listOutbox,
  putSender,
  SenderInputSchema,
  SMTP_SECURITIES,
} from "./emails.service.ts";

const Sender = z
  .object({
    isConfigured: z.boolean(),
    fromAddress: z.string().nullable(),
    fromName: z.string().nullable(),
    dkimSelector: z.string().nullable(),
    usesOwnSmtp: z.boolean(),
    host: z.string().nullable(),
    port: z.number().int().nullable(),
    security: z.enum(SMTP_SECURITIES).nullable(),
    username: z.string().nullable(),
    hasStoredCredential: z.boolean(),
    updatedAt: z.string().nullable(),
  })
  .openapi("EmailSender");

const SenderInput = SenderInputSchema.openapi("EmailSenderInput", {
  example: {
    fromAddress: "hello@marquekey.com",
    fromName: "Marquekey",
    dkimSelector: "mail",
    smtp: null,
  },
});

const RecordCheck = z.object({
  status: z.enum(["pass", "missing", "unknown", "not_checked"]),
  record: z.string().nullable(),
});

const DnsCheck = z
  .object({
    domain: z.string(),
    spf: RecordCheck,
    dkim: RecordCheck.extend({ selector: z.string().nullable() }),
    dmarc: RecordCheck,
  })
  .openapi("EmailSenderDns");

const OutboxEmail = z
  .object({
    id: z.string(),
    status: z.enum(EMAIL_STATUSES),
    attempts: z.number().int(),
    lastError: z.string().nullable(),
    createdAt: z.string(),
    sentAt: z.string().nullable(),
    to: z.string().nullable(),
    subject: z.string().nullable(),
  })
  .openapi("OutboxEmail");

const OutboxEmailDetail = OutboxEmail.extend({ html: z.string().nullable(), text: z.string().nullable() }).openapi(
  "OutboxEmailDetail",
);

const getSenderRoute = defineRoute({
  method: "get",
  path: "/v1/email-settings",
  operationId: "emailSender.get",
  policy: requireCredential,
  responses: { 200: json(Sender), ...problemResponses },
});

const putSenderRoute = defineRoute({
  method: "put",
  path: "/v1/email-settings",
  operationId: "emailSender.update",
  policy: requireCredential,
  secrets: ["password"],
  request: body(SenderInput),
  responses: { 200: json(Sender), ...problemResponses },
});

const dnsRoute = defineRoute({
  method: "post",
  path: "/v1/email-settings/dns-check",
  operationId: "emailSender.checkDns",
  policy: requireCredential,
  responses: { 200: json(DnsCheck), ...problemResponses },
});

const listOutboxRoute = defineRoute({
  method: "get",
  path: "/v1/email-outbox",
  operationId: "emailOutbox.list",
  policy: requireCredential,
  request: { query: PageQuery.extend({ status: z.enum(EMAIL_STATUSES).optional() }) },
  responses: { 200: json(page(OutboxEmail)), ...problemResponses },
});

const getOutboxRoute = defineRoute({
  method: "get",
  path: "/v1/email-outbox/{id}",
  operationId: "emailOutbox.get",
  policy: requireCredential,
  secrets: ["html", "text"],
  request: { params: IdParam },
  responses: { 200: json(OutboxEmailDetail), ...problemResponses },
});

export function registerRoutes(app: App) {
  app.openapi(getSenderRoute, async (c) => c.json(await getSender(c.var.deps, currentPrincipal(c)), 200));
  app.openapi(putSenderRoute, async (c) =>
    c.json(await putSender(c.var.deps, currentPrincipal(c), c.req.valid("json")), 200),
  );
  app.openapi(dnsRoute, async (c) => c.json(await checkSenderDns(c.var.deps, currentPrincipal(c)), 200));
  app.openapi(listOutboxRoute, async (c) =>
    c.json(await listOutbox(c.var.deps, currentPrincipal(c), c.req.valid("query")), 200),
  );
  app.openapi(getOutboxRoute, async (c) =>
    c.json(await getOutbox(c.var.deps, currentPrincipal(c), c.req.valid("param").id), 200),
  );
}
