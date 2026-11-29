import { z } from "@hono/zod-openapi";
import { TRUST_MODES } from "@marquekey/db/products";
import { ROOT_CUSTODIES, ROOT_STATUSES } from "@marquekey/db/trust";
import { FORMAT_LIMITS } from "@marquekey/format/schemas";
import { currentPrincipal, requireCookieSession, requireCredential } from "../../infra/authz.ts";
import type { App } from "../../infra/context.ts";
import { body, defineRoute, IdParam, idSchema, json, problemResponses } from "../../infra/http.ts";
import { rotateIssuer } from "../../trust/trust.issuers.ts";
import { ROOT_MIN_VERSION_MAX } from "../../trust/trust.multiroot.ts";
import { IssuerKey, JWS_MAX_BYTES } from "../../trust/trust.schemas.ts";
import { addRoot, listRoots, promoteRoot, retireRoot, rootAdoption, updateRoot } from "./trust.rotation.ts";

const RootParams = z.object({ id: idSchema(), rootId: idSchema() });
const MinVersion = z.string().trim().min(1).max(ROOT_MIN_VERSION_MAX);

const ProductRoot = z
  .object({
    id: z.string(),
    publicKey: z.string(),
    status: z.enum(ROOT_STATUSES),
    custody: z.enum(ROOT_CUSTODIES),
    minVersion: z.string().nullable(),
    isCurrent: z.boolean(),
    promotedAt: z.string().nullable(),
    certificatesUntil: z.string().nullable(),
    createdAt: z.string(),
  })
  .openapi("ProductRoot");

const ProductRoots = z
  .object({
    trustMode: z.enum(TRUST_MODES),
    isImported: z.boolean(),
    data: z.array(ProductRoot),
    publicKeys: z.array(z.string()),
    issuers: z.array(z.object({ kind: z.enum(["vendor", "reseller", "distribution"]), kid: z.string() })),
    brandsToResign: z.number().int(),
  })
  .openapi("ProductRoots");

const RootAdoption = z
  .object({
    targetPercent: z.number().int(),
    windowDays: z.number().int(),
    roots: z.array(
      z.object({
        rootId: z.string(),
        minVersion: z.string().nullable(),
        total: z.number().int(),
        adopted: z.number().int(),
        left: z.number().int(),
        withoutVersion: z.number().int(),
        percent: z.number(),
        isReached: z.boolean(),
      }),
    ),
  })
  .openapi("RootAdoption");

const RootCreate = z
  .strictObject({
    publicKey: z.string().max(FORMAT_LIMITS.keyBytes).optional(),
    minVersion: MinVersion.optional(),
  })
  .openapi("RootCreate", {
    description: "publicKey is sent only in chain mode, where the root is created in the root app",
    example: { minVersion: "2.0.0" },
  });

const RootUpdate = z
  .strictObject({ minVersion: MinVersion })
  .openapi("RootUpdate", { example: { minVersion: "2.0.0" } });

const RootPromote = z
  .strictObject({
    force: z.boolean().optional(),
    certificates: z
      .array(
        z.strictObject({
          kid: idSchema(),
          certificate: z.string().max(JWS_MAX_BYTES),
        }),
      )
      .max(10_000)
      .optional(),
  })
  .openapi("RootPromote", {
    description: "certificates are sent only in chain mode: one per issuer, signed by the new root in the root app",
    example: { force: false },
  });

const RootRetire = z.strictObject({ force: z.boolean().optional() }).openapi("RootRetire", {
  example: { force: false },
});

const list = defineRoute({
  method: "get",
  path: "/v1/products/{id}/roots",
  operationId: "rootRotation.list",
  summary: "Roots of a product in the current mode",
  policy: requireCredential,
  capability: "trust.rotation",
  whenLocked: "open",
  request: { params: IdParam },
  responses: { 200: json(ProductRoots), ...problemResponses },
});

const adoption = defineRoute({
  method: "get",
  path: "/v1/products/{id}/roots/adoption",
  operationId: "rootRotation.adoption",
  summary: "Activations already running the version that carries each root",
  policy: requireCredential,
  capability: "trust.rotation",
  whenLocked: "open",
  request: { params: IdParam },
  responses: { 200: json(RootAdoption), ...problemResponses },
});

const add = defineRoute({
  method: "post",
  path: "/v1/products/{id}/roots",
  operationId: "rootRotation.add",
  summary: "Add a root to a product",
  policy: requireCookieSession,
  capability: "trust.rotation",
  request: { params: IdParam, ...body(RootCreate) },
  responses: { 201: json(ProductRoot, "Created"), ...problemResponses },
});

const update = defineRoute({
  method: "patch",
  path: "/v1/products/{id}/roots/{rootId}",
  operationId: "rootRotation.update",
  summary: "Declare the version of the product that carries a root",
  policy: requireCookieSession,
  capability: "trust.rotation",
  request: { params: RootParams, ...body(RootUpdate) },
  responses: { 200: json(ProductRoot), ...problemResponses },
});

const promote = defineRoute({
  method: "post",
  path: "/v1/products/{id}/roots/{rootId}/promote",
  operationId: "rootRotation.promote",
  summary: "Certify every issuer with a root and make it the current one",
  policy: requireCookieSession,
  capability: "trust.rotation",
  request: { params: RootParams, ...body(RootPromote) },
  responses: { 200: json(ProductRoot), ...problemResponses },
});

const retire = defineRoute({
  method: "post",
  path: "/v1/products/{id}/roots/{rootId}/retire",
  operationId: "rootRotation.retire",
  summary: "Stop delivering the certificates of a root",
  policy: requireCookieSession,
  capability: "trust.rotation",
  request: { params: RootParams, ...body(RootRetire) },
  responses: {
    200: json(ProductRoot.extend({ brandsToResign: z.number().int() }).openapi("RetiredRoot")),
    ...problemResponses,
  },
});

const rotateIssuerToKms = defineRoute({
  method: "post",
  path: "/v1/kms-keys/{id}/rotate-issuer",
  operationId: "kmsKeys.rotateIssuer",
  summary: "Rotate the issuer of a product and mode to this key",
  policy: requireCookieSession,
  capability: "trust.kms",
  request: {
    params: IdParam,
    ...body(
      z
        .strictObject({ productId: idSchema() })
        .openapi("KmsIssuerRotation", { example: { productId: "prod_01JB7P9K2AQ3XWZ4Y5V6T7S8R9" } }),
    ),
  },
  responses: { 200: json(z.object({ issuer: IssuerKey, request: z.string().nullable() })), ...problemResponses },
});

const addRootOnKms = defineRoute({
  method: "post",
  path: "/v1/kms-keys/{id}/root",
  operationId: "kmsKeys.addRoot",
  summary: "Add a root of a product whose key lives on this key",
  policy: requireCookieSession,
  capability: "trust.kms",
  request: {
    params: IdParam,
    ...body(
      z
        .strictObject({ productId: idSchema(), minVersion: MinVersion.optional() })
        .openapi("KmsRootCreate", { example: { productId: "prod_01JB7P9K2AQ3XWZ4Y5V6T7S8R9", minVersion: "2.0.0" } }),
    ),
  },
  responses: { 201: json(ProductRoot), ...problemResponses },
});

export function registerRoutes(app: App) {
  app.openapi(rotateIssuerToKms, async (c) => {
    const principal = currentPrincipal(c);
    const { productId } = c.req.valid("json");
    return c.json(await rotateIssuer(c.var.deps, principal, productId, principal.mode, c.req.valid("param").id), 200);
  });
  app.openapi(addRootOnKms, async (c) => {
    const { productId, minVersion } = c.req.valid("json");
    const kmsKeyId = c.req.valid("param").id;
    return c.json(await addRoot(c.var.deps, currentPrincipal(c), productId, { minVersion, kmsKeyId }), 201);
  });
  app.openapi(list, async (c) => {
    return c.json(await listRoots(c.var.deps, currentPrincipal(c), c.req.valid("param").id), 200);
  });
  app.openapi(adoption, async (c) => {
    return c.json(await rootAdoption(c.var.deps, currentPrincipal(c), c.req.valid("param").id), 200);
  });
  app.openapi(add, async (c) => {
    const { id } = c.req.valid("param");
    return c.json(await addRoot(c.var.deps, currentPrincipal(c), id, c.req.valid("json")), 201);
  });
  app.openapi(update, async (c) => {
    const { id, rootId } = c.req.valid("param");
    return c.json(await updateRoot(c.var.deps, currentPrincipal(c), id, rootId, c.req.valid("json")), 200);
  });
  app.openapi(promote, async (c) => {
    const { id, rootId } = c.req.valid("param");
    return c.json(await promoteRoot(c.var.deps, currentPrincipal(c), id, rootId, c.req.valid("json")), 200);
  });
  app.openapi(retire, async (c) => {
    const { id, rootId } = c.req.valid("param");
    return c.json(await retireRoot(c.var.deps, currentPrincipal(c), id, rootId, c.req.valid("json")), 200);
  });
}
