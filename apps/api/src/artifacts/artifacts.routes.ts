import { z } from "@hono/zod-openapi";
import { modeSchema } from "@marquekey/contracts/primitives";
import {
  ARTIFACT_CHANNEL_PATTERN,
  ARTIFACT_LICENSE_STATES,
  ARTIFACT_PLATFORM_PATTERN,
  ARTIFACT_SLUG_PATTERN,
  ARTIFACT_STATUSES,
  ARTIFACT_STORAGE_KINDS,
  ARTIFACT_VERSION_PATTERN,
} from "@marquekey/db/artifacts";
import { installablePathSchema } from "@marquekey/format/schemas";
import { defineMessage } from "@marquekey/i18n";
import { currentPrincipal, requireCookieSession, requireCredential } from "../infra/authz.ts";
import type { App } from "../infra/context.ts";
import { body, defineRoute, IdParam, idSchema, json, PageQuery, page, problemResponses } from "../infra/http.ts";
import { S3Config, S3Secrets } from "../storage-destinations/storage-destinations.s3.ts";
import {
  addArtifactFile,
  createArtifact,
  getArtifact,
  listArtifacts,
  publishArtifact,
  purgeArtifact,
  updateArtifact,
  uploadFileContent,
  yankArtifact,
} from "./artifacts.service.ts";
import { putStorage, storageView, verifyStorage } from "./artifacts.storage-config.ts";

const Access = z
  .strictObject({
    states: z
      .array(z.enum(ARTIFACT_LICENSE_STATES))
      .min(1)
      .max(ARTIFACT_LICENSE_STATES.length)
      .default(["valid", "grace"]),
    plans: z.array(idSchema()).max(100).default([]),
    features: z.array(z.string().trim().min(1).max(100)).max(100).default([]),
    public: z.boolean().default(false),
    includeTrials: z.boolean().default(false),
    publishedBefore: z.literal("contract_end").optional(),
  })
  .openapi("ArtifactAccess", {
    example: { states: ["valid", "grace"], plans: [], features: ["sso"], public: false, includeTrials: true },
  });

const ArtifactFile = z
  .object({
    id: z.string(),
    artifactId: z.string(),
    platform: z.string(),
    resellerId: z.string().nullable(),
    filename: z.string(),
    contentType: z.string(),
    size: z.number(),
    sha256: z.string(),
    storage: z.enum(ARTIFACT_STORAGE_KINDS),
    uploadedAt: z.string().nullable(),
    purgedAt: z.string().nullable(),
    createdAt: z.string(),
  })
  .openapi("ArtifactFile");

const Artifact = z
  .object({
    id: z.string(),
    productId: z.string(),
    mode: modeSchema,
    name: z.string(),
    slug: z.string(),
    channel: z.string(),
    version: z.string(),
    notesMd: z.string(),
    access: Access,
    status: z.enum(ARTIFACT_STATUSES),
    publishedAt: z.string().nullable(),
    yankedAt: z.string().nullable(),
    yankReason: z.string().nullable(),
    files: z.array(ArtifactFile),
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .openapi("Artifact");

const UploadTarget = z
  .object({
    method: z.literal("PUT"),
    url: z.string(),
    headers: z.record(z.string(), z.string()),
    expiresAt: z.string(),
    needsCredential: z.boolean(),
  })
  .openapi("ArtifactUploadTarget");

const ArtifactFileCreated = ArtifactFile.extend({ upload: UploadTarget }).openapi("ArtifactFileCreated");

const StorageView = z
  .object({
    kind: z.enum(ARTIFACT_STORAGE_KINDS),
    config: S3Config.nullable(),
    hasCredentials: z.boolean(),
    isDefault: z.boolean(),
    verifiedAt: z.string().nullable(),
    maxFileBytes: z.number().int(),
  })
  .openapi("ArtifactStorage");

const Name = z.string().trim().min(1).max(120);
const Notes = z.string().max(20_000);

const list = defineRoute({
  method: "get",
  path: "/v1/artifacts",
  operationId: "artifacts.list",
  policy: requireCredential,
  request: {
    query: PageQuery.extend({
      productId: idSchema().optional(),
      channel: z.string().regex(new RegExp(ARTIFACT_CHANNEL_PATTERN)).optional(),
      slug: z.string().regex(new RegExp(ARTIFACT_SLUG_PATTERN)).optional(),
      status: z.enum(ARTIFACT_STATUSES).optional(),
    }),
  },
  responses: { 200: json(page(Artifact)), ...problemResponses },
});

const create = defineRoute({
  method: "post",
  path: "/v1/artifacts",
  operationId: "artifacts.create",
  policy: requireCredential,
  capability: "distribution.artifacts",
  request: body(
    z
      .strictObject({
        productId: idSchema(),
        name: Name,
        slug: z.string().regex(new RegExp(ARTIFACT_SLUG_PATTERN)),
        channel: z.string().regex(new RegExp(ARTIFACT_CHANNEL_PATTERN)).default("stable"),
        version: z.string().regex(new RegExp(ARTIFACT_VERSION_PATTERN)),
        notesMd: Notes.default(""),
        access: Access.default({
          states: ["valid", "grace"],
          plans: [],
          features: [],
          public: false,
          includeTrials: false,
        }),
      })
      .openapi("ArtifactInput", {
        example: { productId: "prod_01J...", name: "Server", slug: "server", channel: "stable", version: "2.4.1" },
      }),
  ),
  responses: { 201: json(Artifact), ...problemResponses },
});

const get = defineRoute({
  method: "get",
  path: "/v1/artifacts/{id}",
  operationId: "artifacts.get",
  policy: requireCredential,
  request: { params: IdParam },
  responses: { 200: json(Artifact), ...problemResponses },
});

const update = defineRoute({
  method: "patch",
  path: "/v1/artifacts/{id}",
  operationId: "artifacts.update",
  policy: requireCredential,
  capability: "distribution.artifacts",
  request: {
    params: IdParam,
    ...body(
      z
        .strictObject({ name: Name.optional(), notesMd: Notes.optional(), access: Access.optional() })
        .refine(
          (value) => Object.values(value).some((field) => field !== undefined),
          defineMessage("nothing to update").id,
        )
        .openapi("ArtifactPatch", { example: { notesMd: "Fixes the importer." } }),
    ),
  },
  responses: { 200: json(Artifact), ...problemResponses },
});

const publish = defineRoute({
  method: "post",
  path: "/v1/artifacts/{id}/publish",
  operationId: "artifacts.publish",
  policy: requireCredential,
  capability: "distribution.artifacts",
  request: { params: IdParam },
  responses: { 200: json(Artifact), ...problemResponses },
});

const yank = defineRoute({
  method: "post",
  path: "/v1/artifacts/{id}/yank",
  operationId: "artifacts.yank",
  policy: requireCredential,
  capability: "distribution.artifacts",
  request: {
    params: IdParam,
    ...body(
      z.strictObject({ reason: z.string().trim().min(1).max(500).optional() }).openapi("ArtifactYankInput", {
        example: { reason: "Corrupt installer" },
      }),
    ),
  },
  responses: { 200: json(Artifact), ...problemResponses },
});

const addFile = defineRoute({
  method: "post",
  path: "/v1/artifacts/{id}/files",
  operationId: "artifacts.addFile",
  policy: requireCredential,
  capability: "distribution.artifacts",
  request: {
    params: IdParam,
    ...body(
      z
        .strictObject({
          platform: z.string().regex(new RegExp(ARTIFACT_PLATFORM_PATTERN)),
          filename: z
            .string()
            .trim()
            .min(1)
            .max(200)
            .refine(
              (value) => !value.includes("/") && installablePathSchema.safeParse(value).success,
              defineMessage("filename: not a file name").id,
            ),
          contentType: z
            .string()
            .trim()
            .max(100)
            .regex(/^[A-Za-z0-9][A-Za-z0-9!#$&^_.+-]*\/[A-Za-z0-9][A-Za-z0-9!#$&^_.+-]*$/)
            .default("application/octet-stream"),
          size: z.number().int().min(1),
          sha256: z.string().regex(/^[0-9a-f]{64}$/),
          resellerId: idSchema().optional(),
        })
        .openapi("ArtifactFileInput", {
          example: {
            platform: "linux-amd64",
            filename: "app-linux-amd64.tar.gz",
            contentType: "application/gzip",
            size: 1048576,
            sha256: "0000000000000000000000000000000000000000000000000000000000000000",
          },
        }),
    ),
  },
  responses: { 201: json(ArtifactFileCreated), ...problemResponses },
});

const uploadContent = defineRoute({
  method: "put",
  path: "/v1/artifacts/{id}/files/{fileId}/content",
  operationId: "artifacts.uploadContent",
  policy: requireCredential,
  description:
    "Uploads the content of a file through the server, with any file storage: the server checks the declared size and sha256 before it stores the file. The dashboard uploads this way; with S3, CI can use the presigned URL of addFile instead.",
  capability: "distribution.artifacts",
  request: {
    params: z.object({ id: idSchema(), fileId: idSchema() }),
    body: {
      content: { "application/octet-stream": { schema: z.string().openapi({ type: "string", format: "binary" }) } },
      required: true,
    },
  },
  responses: { 200: json(ArtifactFile), ...problemResponses },
});

const purge = defineRoute({
  method: "post",
  path: "/v1/artifacts/{id}/purge",
  operationId: "artifacts.purge",
  policy: requireCredential,
  request: { params: IdParam },
  responses: { 200: json(Artifact), ...problemResponses },
});

const getStorage = defineRoute({
  method: "get",
  path: "/v1/artifact-storage",
  operationId: "artifactStorage.get",
  policy: requireCookieSession,
  responses: { 200: json(StorageView), ...problemResponses },
});

const StorageInput = z
  .strictObject({
    kind: z.enum(ARTIFACT_STORAGE_KINDS),
    config: S3Config.optional(),
    credentials: S3Secrets.optional(),
  })
  .refine(
    (value) => value.kind === "s3" || (value.config === undefined && value.credentials === undefined),
    defineMessage("local storage has no config").id,
  )
  .refine(
    (value) => value.kind === "local" || value.config !== undefined,
    defineMessage("config: required for S3 storage").id,
  )
  .openapi("ArtifactStorageInput", {
    example: {
      kind: "s3",
      config: { region: "us-east-1", bucket: "my-releases" },
      credentials: { accessKeyId: "AKIAEXAMPLE", secretAccessKey: "example-secret-access-key" },
    },
  });

const putStorageRoute = defineRoute({
  method: "put",
  path: "/v1/artifact-storage",
  operationId: "artifactStorage.put",
  policy: requireCookieSession,
  secrets: ["secretAccessKey"],
  request: body(StorageInput),
  responses: { 200: json(StorageView), ...problemResponses },
});

const verify = defineRoute({
  method: "post",
  path: "/v1/artifact-storage/verify",
  operationId: "artifactStorage.verify",
  policy: requireCookieSession,
  responses: { 200: json(StorageView), ...problemResponses },
});

export function registerRoutes(app: App) {
  app.openapi(list, async (c) =>
    c.json(await listArtifacts(c.var.deps, currentPrincipal(c), c.req.valid("query")), 200),
  );
  app.openapi(create, async (c) =>
    c.json(await createArtifact(c.var.deps, currentPrincipal(c), c.req.valid("json")), 201),
  );
  app.openapi(get, async (c) =>
    c.json(await getArtifact(c.var.deps, currentPrincipal(c), c.req.valid("param").id), 200),
  );
  app.openapi(update, async (c) =>
    c.json(await updateArtifact(c.var.deps, currentPrincipal(c), c.req.valid("param").id, c.req.valid("json")), 200),
  );
  app.openapi(publish, async (c) =>
    c.json(await publishArtifact(c.var.deps, currentPrincipal(c), c.req.valid("param").id), 200),
  );
  app.openapi(yank, async (c) =>
    c.json(
      await yankArtifact(c.var.deps, currentPrincipal(c), c.req.valid("param").id, c.req.valid("json").reason),
      200,
    ),
  );
  app.openapi(purge, async (c) =>
    c.json(await purgeArtifact(c.var.deps, currentPrincipal(c), c.req.valid("param").id), 200),
  );
  app.openapi(addFile, async (c) =>
    c.json(await addArtifactFile(c.var.deps, currentPrincipal(c), c.req.valid("param").id, c.req.valid("json")), 201),
  );
  app.openapi(uploadContent, async (c) => {
    const { id, fileId } = c.req.valid("param");
    return c.json(await uploadFileContent(c.var.deps, currentPrincipal(c), id, fileId, c.req.raw.body), 200);
  });
  app.openapi(getStorage, async (c) => c.json(await storageView(c.var.deps, currentPrincipal(c)), 200));
  app.openapi(putStorageRoute, async (c) => {
    const input = c.req.valid("json");
    return c.json(
      await putStorage(
        c.var.deps,
        currentPrincipal(c),
        input.kind === "local"
          ? { kind: "local" }
          : { kind: "s3", config: input.config as never, credentials: input.credentials },
      ),
      200,
    );
  });
  app.openapi(verify, async (c) => c.json(await verifyStorage(c.var.deps, currentPrincipal(c)), 200));
}
