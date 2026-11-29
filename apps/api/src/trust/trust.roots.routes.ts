import { z } from "@hono/zod-openapi";
import { modeSchema } from "@marquekey/contracts/primitives";
import { TRUST_MODES } from "@marquekey/db/products";
import { ROOT_CUSTODIES, ROOT_STATUSES } from "@marquekey/db/trust";
import { currentPrincipal, requireCookieSession, requireCredential } from "../infra/authz.ts";
import type { App } from "../infra/context.ts";
import { body, defineRoute, IdParam, json, problemResponses } from "../infra/http.ts";
import {
  createRoot,
  downloadRootBackup,
  getPublicKeys,
  getTrust,
  importRoot,
  markRootCompromised,
  moveRootToChain,
} from "./trust.roots.ts";
import { LiveOrTestParams, ModeParams, ROOT_FILE_EXAMPLE, RootFile } from "./trust.schemas.ts";

const Root = z
  .object({
    id: z.string(),
    publicKey: z.string(),
    status: z.enum(ROOT_STATUSES),
    custody: z.enum(ROOT_CUSTODIES),
    backupDownloadedAt: z.string().nullable(),
    createdAt: z.string(),
  })
  .openapi("Root");

const Trust = z
  .object({
    productId: z.string(),
    mode: modeSchema,
    trustMode: z.enum(TRUST_MODES),
    root: Root.nullable(),
    activeKid: z.string().nullable(),
    revocationSeq: z.number().int().nullable(),
  })
  .openapi("Trust");

const PublicRoot = z
  .object({ publicKey: z.string(), kid: z.string(), status: z.enum(ROOT_STATUSES) })
  .nullable()
  .openapi("PublicRoot");

const PublicKeys = z.object({ productId: z.string(), test: PublicRoot, live: PublicRoot }).openapi("ProductPublicKeys");

const publicKeys = defineRoute({
  method: "get",
  path: "/v1/products/{id}/public-keys",
  operationId: "roots.publicKeys",
  summary: "Public keys of the test and live roots of a product",
  policy: requireCredential,
  request: { params: IdParam },
  responses: { 200: json(PublicKeys), ...problemResponses },
});

const get = defineRoute({
  method: "get",
  path: "/v1/products/{id}/modes/{mode}/root",
  operationId: "roots.get",
  policy: requireCredential,
  request: { params: ModeParams },
  responses: { 200: json(Trust), ...problemResponses },
});

const create = defineRoute({
  method: "post",
  path: "/v1/products/{id}/modes/{mode}/root",
  operationId: "roots.create",
  policy: requireCookieSession,
  request: { params: ModeParams },
  responses: { 201: json(Trust, "Created"), ...problemResponses },
});

const backup = defineRoute({
  method: "post",
  path: "/v1/products/{id}/modes/{mode}/root/backup",
  operationId: "roots.backup",
  policy: requireCookieSession,
  secrets: ["privateKey"],
  request: { params: ModeParams },
  responses: {
    200: json(z.object({ fileName: z.string(), file: RootFile }).openapi("RootBackupOneTimeSecret")),
    ...problemResponses,
  },
});

const importFile = defineRoute({
  method: "post",
  path: "/v1/products/{id}/modes/{mode}/root/import",
  operationId: "roots.import",
  policy: requireCookieSession,
  secrets: ["privateKey"],
  request: {
    params: ModeParams,
    ...body(z.strictObject({ file: RootFile }).openapi("RootImportInput", { example: { file: ROOT_FILE_EXAMPLE } })),
  },
  responses: { 200: json(Trust), ...problemResponses },
});

const moveToChain = defineRoute({
  method: "post",
  path: "/v1/products/{id}/modes/{mode}/root/chain",
  operationId: "roots.moveToChain",
  policy: requireCookieSession,
  secrets: ["privateKey"],
  request: {
    params: LiveOrTestParams,
    ...body(
      z.strictObject({ file: RootFile }).openapi("RootChainInput", {
        description: "The current backup of the root, already imported in the root app",
        example: { file: ROOT_FILE_EXAMPLE },
      }),
    ),
  },
  responses: { 200: json(Trust), ...problemResponses },
});

const compromised = defineRoute({
  method: "post",
  path: "/v1/products/{id}/modes/{mode}/root/compromised",
  operationId: "roots.markCompromised",
  policy: requireCookieSession,
  request: { params: ModeParams },
  responses: {
    200: json(Trust.extend({ compromisedRootId: z.string() }).openapi("CompromisedRoot")),
    ...problemResponses,
  },
});

export function registerRoutes(app: App) {
  app.openapi(publicKeys, async (c) => {
    const { id } = c.req.valid("param");
    return c.json(await getPublicKeys(c.var.deps, currentPrincipal(c), id), 200);
  });
  app.openapi(get, async (c) => {
    const { id, mode } = c.req.valid("param");
    return c.json(await getTrust(c.var.deps, currentPrincipal(c), id, mode), 200);
  });
  app.openapi(create, async (c) => {
    const { id, mode } = c.req.valid("param");
    return c.json(await createRoot(c.var.deps, currentPrincipal(c), id, mode), 201);
  });
  app.openapi(backup, async (c) => {
    const { id, mode } = c.req.valid("param");
    return c.json(await downloadRootBackup(c.var.deps, currentPrincipal(c), id, mode), 200);
  });
  app.openapi(importFile, async (c) => {
    const { id, mode } = c.req.valid("param");
    return c.json(await importRoot(c.var.deps, currentPrincipal(c), id, mode, c.req.valid("json")), 200);
  });
  app.openapi(moveToChain, async (c) => {
    const { id, mode } = c.req.valid("param");
    return c.json(await moveRootToChain(c.var.deps, currentPrincipal(c), id, mode, c.req.valid("json")), 200);
  });
  app.openapi(compromised, async (c) => {
    const { id, mode } = c.req.valid("param");
    return c.json(await markRootCompromised(c.var.deps, currentPrincipal(c), id, mode), 200);
  });
}
