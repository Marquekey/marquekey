import { z } from "@hono/zod-openapi";
import { BASE64URL_32_BYTES } from "@marquekey/format/verify";
import { currentPrincipal, requireCredential } from "../../infra/authz.ts";
import type { App } from "../../infra/context.ts";
import { body, defineRoute, IdParam, idSchema, json, PageQuery, page, problemResponses } from "../../infra/http.ts";
import { createRelay, listRelays, relayConfig } from "./airgap.relays.ts";
import { batchResult, createBatch, listBatches } from "./airgap.service.ts";

const FILE_EXAMPLE = "eyJhbGciOiJFZERTQSIsInR5cCI6ImFjdGl2YXRpb24tcmVxdWVzdCtqd3QifQ.e30.c2ln\n";

const RELAY_NAME_MAX_CHARACTERS = 120;
const RELAY_LICENSES_MAX = 1_000;

const File = z.string().min(1);

const BatchUpload = z
  .strictObject({ productId: idSchema(), file: File })
  .openapi("AirgapBatchUpload", { example: { productId: "prod_01JB7P9K2AQ3XWZ4Y5V6T7S8R9", file: FILE_EXAMPLE } });

const Batch = z
  .object({
    id: z.string(),
    productId: z.string(),
    requestCount: z.number().int(),
    okCount: z.number().int(),
    errorCount: z.number().int(),
    createdAt: z.string(),
  })
  .openapi("AirgapBatch");

const RelayInput = z
  .strictObject({
    productId: idSchema(),
    name: z.string().trim().min(1).max(RELAY_NAME_MAX_CHARACTERS),
    publicKey: z.string().regex(BASE64URL_32_BYTES),
    licenseIds: z.array(idSchema()).max(RELAY_LICENSES_MAX).default([]),
  })
  .openapi("RelayInput", {
    example: {
      productId: "prod_01JB7P9K2AQ3XWZ4Y5V6T7S8R9",
      name: "Plant network",
      publicKey: "11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo",
      licenseIds: [],
    },
  });

const Relay = z
  .object({
    id: z.string(),
    productId: z.string(),
    name: z.string(),
    licenseIds: z.array(z.string()),
    publicKey: z.string(),
    lastImportAt: z.string().nullable(),
    lastExportAt: z.string().nullable(),
    createdAt: z.string(),
  })
  .openapi("Relay");

const RelayConfig = z
  .object({
    relayId: z.string(),
    productId: z.string(),
    mode: z.string(),
    documentMode: z.string(),
    licenseIds: z.array(z.string()),
    publicKey: z.string(),
    roots: z.array(z.string()),
    renewSeconds: z.number().int(),
    warnSeconds: z.number().int(),
    requestMaxAgeSeconds: z.number().int(),
    maxInstances: z.number().int(),
    batchMaxRequests: z.number().int(),
  })
  .openapi("RelayConfig");

const create = defineRoute({
  method: "post",
  path: "/v1/airgap/batches",
  operationId: "airgap.createBatch",
  policy: requireCredential,
  capability: "activations.airgapped",
  whenLocked: "open",
  secrets: ["file"],
  request: { ...body(BatchUpload) },
  responses: { 201: json(Batch, "Processed"), ...problemResponses },
});

const list = defineRoute({
  method: "get",
  path: "/v1/airgap/batches",
  operationId: "airgap.listBatches",
  policy: requireCredential,
  capability: "activations.airgapped",
  whenLocked: "open",
  request: { query: PageQuery.extend({ productId: idSchema().optional() }) },
  responses: { 200: json(page(Batch)), ...problemResponses },
});

const result = defineRoute({
  method: "get",
  path: "/v1/airgap/batches/{id}/result",
  operationId: "airgap.batchResult",
  policy: requireCredential,
  capability: "activations.airgapped",
  whenLocked: "open",
  request: { params: IdParam },
  responses: {
    200: {
      description: "The .mkbatch answer, one JSON line per request",
      content: { "text/plain": { schema: z.string() } },
    },
    ...problemResponses,
  },
});

const relayList = defineRoute({
  method: "get",
  path: "/v1/relays",
  operationId: "relays.list",
  policy: requireCredential,
  capability: "activations.airgapped",
  whenLocked: "open",
  request: { query: PageQuery.extend({ productId: idSchema().optional() }) },
  responses: { 200: json(page(Relay)), ...problemResponses },
});

const relayCreate = defineRoute({
  method: "post",
  path: "/v1/relays",
  operationId: "relays.create",
  policy: requireCredential,
  capability: "activations.airgapped",
  request: { ...body(RelayInput) },
  responses: { 201: json(Relay, "Registered"), ...problemResponses },
});

const relayConfigGet = defineRoute({
  method: "get",
  path: "/v1/relays/{id}/config",
  operationId: "relays.config",
  policy: requireCredential,
  capability: "activations.airgapped",
  whenLocked: "open",
  request: { params: IdParam },
  responses: { 200: json(RelayConfig), ...problemResponses },
});

export function registerRoutes(app: App) {
  app.openapi(create, async (c) =>
    c.json(await createBatch(c.var.deps, currentPrincipal(c), c.req.valid("json")), 201),
  );
  app.openapi(list, async (c) => c.json(await listBatches(c.var.deps, currentPrincipal(c), c.req.valid("query")), 200));
  app.openapi(result, async (c) => {
    const { id } = c.req.valid("param");
    const output = await batchResult(c.var.deps, currentPrincipal(c), id);
    c.header("content-disposition", `attachment; filename="${id}.mkbatch"`);
    return c.text(output, 200);
  });
  app.openapi(relayList, async (c) =>
    c.json(await listRelays(c.var.deps, currentPrincipal(c), c.req.valid("query")), 200),
  );
  app.openapi(relayCreate, async (c) =>
    c.json(await createRelay(c.var.deps, currentPrincipal(c), c.req.valid("json")), 201),
  );
  app.openapi(relayConfigGet, async (c) =>
    c.json(await relayConfig(c.var.deps, currentPrincipal(c), c.req.valid("param").id), 200),
  );
}
