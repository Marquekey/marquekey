import { z } from "@hono/zod-openapi";
import {
  artifactDownloadResponseSchema,
  artifactReleaseSchema,
  artifactsLatestQuerySchema,
  artifactsQuerySchema,
  artifactsResponseSchema,
} from "@marquekey/contracts/instance";
import { type LiveOrTest, liveOrTestSchema } from "@marquekey/contracts/primitives";
import type { Context } from "hono";
import { getCookie } from "hono/cookie";
import { requireInstanceSignature } from "../activations/activations.signature.ts";
import { currentPrincipal, PUBLIC, requireCredential } from "../infra/authz.ts";
import type { App, AppEnv, SignedInstance } from "../infra/context.ts";
import { requestedModeOf, siteHostOf } from "../infra/host-routing.ts";
import { body, defineRoute, IdParam, idSchema, json, problemResponses } from "../infra/http.ts";
import type { PortalRequest } from "../portal/portal.service.ts";
import { sessionCookieName, storeAccessOf } from "../store-accounts/store-accounts.session.ts";
import {
  instanceDownload,
  latestInstanceArtifact,
  listInstanceArtifacts,
  openLocalFile,
  type PublicTarget,
  portalDownload,
  portalDownloads,
  publicDownload,
  publicManifest,
  type RequestOrigin,
  vendorDownload,
} from "./artifacts.download.ts";
import { attachment } from "./artifacts.storage.ts";

const INSTANCE = ["instance"];
const Selector = z.string().regex(/^[a-z0-9][a-z0-9._-]{0,63}$/);
const Slug = z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/);
const LatestQuery = artifactsLatestQuerySchema.extend({
  slug: artifactsLatestQuerySchema.shape.slug.openapi({ example: "server" }),
});
const Download = artifactDownloadResponseSchema.openapi("ArtifactDownload");
const Release = artifactReleaseSchema.openapi("ArtifactRelease");
const PublicParams = z.object({ slug: z.string().min(1).max(63).openapi({ example: "my-product" }) });
const FileParam = z.object({ fileId: idSchema() });

const PortalReleases = z
  .object({
    data: z.array(
      z.object({
        id: z.string(),
        name: z.string(),
        slug: z.string(),
        channel: z.string(),
        version: z.string(),
        notesMd: z.string(),
        publishedAt: z.string().nullable(),
        files: z.array(
          z.object({
            id: z.string(),
            platform: z.string(),
            filename: z.string(),
            size: z.number(),
            sha256: z.string(),
          }),
        ),
      }),
    ),
  })
  .openapi("PortalReleases");

const list = defineRoute({
  method: "get",
  path: "/v1/instance/artifacts",
  operationId: "instance.artifacts",
  policy: requireInstanceSignature,
  tags: INSTANCE,
  request: { query: artifactsQuerySchema },
  responses: { 200: json(artifactsResponseSchema.openapi("ArtifactReleases")), ...problemResponses },
});

const latest = defineRoute({
  method: "get",
  path: "/v1/instance/artifacts/latest",
  operationId: "instance.artifactsLatest",
  policy: requireInstanceSignature,
  tags: INSTANCE,
  request: { query: LatestQuery },
  responses: { 200: json(Release), ...problemResponses },
});

const instanceFile = defineRoute({
  method: "post",
  path: "/v1/instance/artifacts/{fileId}/download",
  operationId: "instance.artifactDownload",
  policy: requireInstanceSignature,
  tags: INSTANCE,
  request: { params: FileParam },
  responses: { 200: json(Download), ...problemResponses },
});

const portalList = defineRoute({
  method: "get",
  path: "/v1/portal/licenses/{id}/downloads",
  operationId: "portal.listDownloads",
  policy: PUBLIC,
  request: { params: IdParam },
  responses: { 200: json(PortalReleases), ...problemResponses },
});

const portalFile = defineRoute({
  method: "post",
  path: "/v1/portal/artifact-files/{fileId}/download",
  operationId: "portal.downloadFile",
  policy: PUBLIC,
  request: {
    params: FileParam,
    ...body(
      z.strictObject({ licenseId: idSchema() }).openapi("PortalDownloadInput", {
        example: { licenseId: "lic_01J..." },
      }),
    ),
  },
  responses: { 200: json(Download), ...problemResponses },
});

const publicRelease = defineRoute({
  method: "get",
  path: "/v1/public/products/{slug}/artifacts/manifest",
  operationId: "publicArtifacts.manifest",
  policy: PUBLIC,
  request: {
    params: PublicParams,
    query: z.object({
      artifact: Slug.openapi({ example: "server" }),
      channel: Slug.optional(),
      platform: Selector.optional(),
      mode: liveOrTestSchema.optional().openapi({ example: "live" }),
    }),
  },
  responses: { 200: json(Release), ...problemResponses },
});

const publicFile = defineRoute({
  method: "post",
  path: "/v1/public/products/{slug}/artifact-files/{fileId}/download",
  operationId: "publicArtifacts.download",
  policy: PUBLIC,
  request: {
    params: PublicParams.extend(FileParam.shape),
    query: z.object({ mode: liveOrTestSchema.optional().openapi({ example: "live" }) }),
  },
  responses: { 200: json(Download), ...problemResponses },
});

const vendorFile = defineRoute({
  method: "post",
  path: "/v1/artifact-files/{fileId}/download",
  operationId: "artifactFiles.download",
  policy: requireCredential,
  request: {
    params: FileParam,
    ...body(
      z.strictObject({ licenseId: idSchema().optional() }).openapi("ArtifactDownloadInput", {
        example: { licenseId: "lic_01J..." },
      }),
    ),
  },
  responses: { 200: json(Download), ...problemResponses },
});

const content = defineRoute({
  method: "get",
  path: "/v1/artifact-files/{fileId}/content",
  operationId: "artifactFiles.content",
  policy: PUBLIC,
  request: {
    params: FileParam,
    query: z.object({
      v: z
        .string()
        .regex(/^[0-9A-Za-z_]{1,64}$/)
        .openapi({ example: "ven_01J" }),
      exp: z
        .string()
        .regex(/^[0-9]{1,12}$/)
        .openapi({ example: "1790000000" }),
      dl: idSchema(),
      sig: z
        .string()
        .regex(/^[0-9a-f]{64}$/)
        .openapi({ example: "0".repeat(64) }),
    }),
  },
  responses: {
    200: {
      description: "The file",
      content: { "application/octet-stream": { schema: z.string().openapi({ type: "string", format: "binary" }) } },
    },
    ...problemResponses,
  },
});

function signedOf(c: Context<AppEnv>): SignedInstance {
  const signed = c.var.signedInstance;
  if (!signed) {
    throw new Error("the route needs a signed instance");
  }
  return signed;
}

function portalRequest(c: Context<AppEnv>, write = false): PortalRequest {
  return {
    hostname: siteHostOf(c),
    access: storeAccessOf(c),
    cookieOf: (mode: LiveOrTest) => getCookie(c, sessionCookieName(mode)),
    ...(write ? { origin: c.req.header("origin") ?? "" } : {}),
  };
}

function originOf(c: Context<AppEnv>): RequestOrigin {
  return { host: new URL(c.req.url).host, hostname: siteHostOf(c) };
}

function publicTarget(c: Context<AppEnv>, slug: string, mode: LiveOrTest | undefined): PublicTarget {
  return { hostname: siteHostOf(c), slug, mode: requestedModeOf(c, mode), ip: c.var.clientIp };
}

export function registerRoutes(app: App) {
  app.openapi(list, async (c) =>
    c.json(await listInstanceArtifacts(c.var.deps, signedOf(c), c.req.valid("query")), 200),
  );
  app.openapi(latest, async (c) =>
    c.json(await latestInstanceArtifact(c.var.deps, signedOf(c), c.req.valid("query"), originOf(c)), 200),
  );
  app.openapi(instanceFile, async (c) =>
    c.json(
      await instanceDownload(c.var.deps, signedOf(c), {
        fileId: c.req.valid("param").fileId,
        ip: c.var.clientIp,
        origin: originOf(c),
      }),
      200,
    ),
  );
  app.openapi(portalList, async (c) =>
    c.json(await portalDownloads(c.var.deps, portalRequest(c), c.req.valid("param").id), 200),
  );
  app.openapi(portalFile, async (c) =>
    c.json(
      await portalDownload(c.var.deps, portalRequest(c, true), {
        fileId: c.req.valid("param").fileId,
        licenseId: c.req.valid("json").licenseId,
        ip: c.var.clientIp,
        origin: originOf(c),
      }),
      200,
    ),
  );
  app.openapi(publicRelease, async (c) => {
    const { artifact, channel, platform, mode } = c.req.valid("query");
    const target = publicTarget(c, c.req.valid("param").slug, mode);
    return c.json(await publicManifest(c.var.deps, target, { artifact, channel, platform }), 200);
  });
  app.openapi(publicFile, async (c) => {
    const { slug, fileId } = c.req.valid("param");
    return c.json(await publicDownload(c.var.deps, publicTarget(c, slug, c.req.valid("query").mode), fileId), 200);
  });
  app.openapi(vendorFile, async (c) =>
    c.json(
      await vendorDownload(c.var.deps, currentPrincipal(c), {
        fileId: c.req.valid("param").fileId,
        licenseId: c.req.valid("json").licenseId,
        ip: c.var.clientIp,
      }),
      200,
    ),
  );
  app.openapi(content, async (c) => {
    const { fileId } = c.req.valid("param");
    const { file, size, stream } = await openLocalFile(c.var.deps, { fileId, ...c.req.valid("query") });
    return c.body(stream, 200, {
      "content-type": file.contentType,
      "content-length": String(size),
      "content-disposition": attachment(file.filename),
      "x-content-type-options": "nosniff",
      "cache-control": "no-store",
    });
  });
}
