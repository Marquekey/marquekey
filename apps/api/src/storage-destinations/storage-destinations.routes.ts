import { z } from "@hono/zod-openapi";
import { currentSession, requireOperator } from "../infra/authz.ts";
import type { App } from "../infra/context.ts";
import { body, defineRoute, IdParam, json, PageQuery, page, problemResponses } from "../infra/http.ts";
import { S3Config, S3Secrets } from "./storage-destinations.s3.ts";
import {
  createDestination,
  deleteDestination,
  listDestinations,
  testDestination,
  updateDestination,
} from "./storage-destinations.service.ts";

const Name = z.string().trim().min(1).max(100);

const StorageDestination = z
  .object({
    id: z.string(),
    name: z.string(),
    provider: z.literal("s3"),
    config: S3Config,
    endpoint: z.string(),
    isInUse: z.boolean(),
    lastTest: z
      .object({
        at: z.string(),
        ok: z.boolean(),
        isCurrent: z.boolean(),
        failedStep: z.enum(["connect", "write", "list", "read", "delete"]).nullable(),
        message: z.string().nullable(),
      })
      .nullable(),
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .openapi("StorageDestination");

const list = defineRoute({
  method: "get",
  path: "/v1/storage-destinations",
  operationId: "storageDestinations.list",
  policy: requireOperator,
  request: { query: PageQuery },
  responses: { 200: json(page(StorageDestination)), ...problemResponses },
});

const create = defineRoute({
  method: "post",
  path: "/v1/storage-destinations",
  operationId: "storageDestinations.create",
  policy: requireOperator,
  secrets: ["secretAccessKey"],
  request: body(
    z
      .strictObject({ name: Name, provider: z.literal("s3"), config: S3Config, secrets: S3Secrets })
      .openapi("StorageDestinationInput", {
        example: {
          name: "Offsite bucket",
          provider: "s3",
          config: { region: "us-east-1", bucket: "instance-backups" },
          secrets: { accessKeyId: "AKIAEXAMPLE", secretAccessKey: "example-secret-access-key" },
        },
      }),
  ),
  responses: { 201: json(StorageDestination), ...problemResponses },
});

const update = defineRoute({
  method: "patch",
  path: "/v1/storage-destinations/{id}",
  operationId: "storageDestinations.update",
  policy: requireOperator,
  secrets: ["secretAccessKey"],
  request: {
    params: IdParam,
    ...body(
      z
        .strictObject({ name: Name.optional(), config: S3Config.optional(), secrets: S3Secrets.optional() })
        .openapi("StorageDestinationUpdate"),
    ),
  },
  responses: { 200: json(StorageDestination), ...problemResponses },
});

const remove = defineRoute({
  method: "delete",
  path: "/v1/storage-destinations/{id}",
  operationId: "storageDestinations.delete",
  policy: requireOperator,
  request: { params: IdParam },
  responses: { 200: json(z.object({ status: z.literal(true) })), ...problemResponses },
});

const probe = defineRoute({
  method: "post",
  path: "/v1/storage-destinations/{id}/test",
  operationId: "storageDestinations.test",
  policy: requireOperator,
  request: { params: IdParam },
  responses: { 200: json(StorageDestination), ...problemResponses },
});

export function registerRoutes(app: App) {
  app.openapi(list, async (c) => c.json(await listDestinations(c.var.deps, c.req.valid("query")), 200));
  app.openapi(create, async (c) => {
    const { name, config, secrets } = c.req.valid("json");
    return c.json(await createDestination(c.var.deps, currentSession(c), { name, config, secrets }), 201);
  });
  app.openapi(update, async (c) =>
    c.json(await updateDestination(c.var.deps, currentSession(c), c.req.valid("param").id, c.req.valid("json")), 200),
  );
  app.openapi(remove, async (c) =>
    c.json(await deleteDestination(c.var.deps, currentSession(c), c.req.valid("param").id), 200),
  );
  app.openapi(probe, async (c) => c.json(await testDestination(c.var.deps, c.req.valid("param").id), 200));
}
