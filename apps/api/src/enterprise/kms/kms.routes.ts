import { z } from "@hono/zod-openapi";
import { KMS_KEY_PURPOSES, KMS_KEY_STATUSES, KMS_PROVIDERS } from "@marquekey/db/enterprise/kms";
import { currentPrincipal, requireCookieSession } from "../../infra/authz.ts";
import type { App } from "../../infra/context.ts";
import { body, defineRoute, IdParam, json, problemResponses } from "../../infra/http.ts";
import { SUPPORTED_PROVIDERS } from "./kms.providers.ts";
import { createKmsKey, listKmsKeys, retireKmsKey, testKmsKey } from "./kms.service.ts";

const KEY_REF_MAX = 512;
const CREDENTIAL_MAX = 8_192;
const SECRET_FIELDS = ["privateKey", "pin"];

const credential = z.string().max(CREDENTIAL_MAX);

const KmsKey = z
  .object({
    id: z.string(),
    provider: z.enum(KMS_PROVIDERS),
    mldsaKeyRef: z.string(),
    ed25519KeyRef: z.string(),
    publicKey: z.string(),
    purpose: z.enum(KMS_KEY_PURPOSES),
    status: z.enum(KMS_KEY_STATUSES),
    createdAt: z.string(),
  })
  .openapi("KmsKey");

const KmsKeyCreate = z
  .strictObject({
    provider: z.enum(SUPPORTED_PROVIDERS),
    mldsaKeyRef: z.string().trim().min(1).max(KEY_REF_MAX),
    ed25519KeyRef: z.string().trim().min(1).max(KEY_REF_MAX),
    purpose: z.enum(KMS_KEY_PURPOSES),
    credentials: z.strictObject({
      clientEmail: credential.optional(),
      privateKey: credential.optional(),
      label: credential.optional(),
      pin: credential.optional(),
    }),
  })
  .openapi("KmsKeyCreate", {
    description:
      "one ML-DSA-65 key and one Ed25519 key of the same service; credentials depend on the provider and are never returned",
    example: {
      provider: "gcp_kms",
      mldsaKeyRef: "projects/acme/locations/global/keyRings/licensing/cryptoKeys/issuer-mldsa/cryptoKeyVersions/1",
      ed25519KeyRef: "projects/acme/locations/global/keyRings/licensing/cryptoKeys/issuer-ed25519/cryptoKeyVersions/1",
      purpose: "issuer",
      credentials: { clientEmail: "signer@acme.iam.gserviceaccount.com", privateKey: "<service account key>" },
    },
  });

const list = defineRoute({
  method: "get",
  path: "/v1/kms-keys",
  operationId: "kmsKeys.list",
  policy: requireCookieSession,
  capability: "trust.kms",
  whenLocked: "open",
  responses: { 200: json(z.object({ data: z.array(KmsKey) })), ...problemResponses },
});

const create = defineRoute({
  method: "post",
  path: "/v1/kms-keys",
  operationId: "kmsKeys.create",
  policy: requireCookieSession,
  capability: "trust.kms",
  secrets: SECRET_FIELDS,
  request: body(KmsKeyCreate),
  responses: { 201: json(KmsKey), ...problemResponses },
});

const check = defineRoute({
  method: "post",
  path: "/v1/kms-keys/{id}/test",
  operationId: "kmsKeys.test",
  policy: requireCookieSession,
  capability: "trust.kms",
  whenLocked: "open",
  request: { params: IdParam },
  responses: { 200: json(z.object({ isWorking: z.boolean(), kmsKey: KmsKey })), ...problemResponses },
});

const remove = defineRoute({
  method: "delete",
  path: "/v1/kms-keys/{id}",
  operationId: "kmsKeys.delete",
  policy: requireCookieSession,
  capability: "trust.kms",
  whenLocked: "open",
  request: { params: IdParam },
  responses: { 200: json(KmsKey), ...problemResponses },
});

export function registerRoutes(app: App) {
  app.openapi(list, async (c) => c.json(await listKmsKeys(c.var.deps, currentPrincipal(c)), 200));
  app.openapi(create, async (c) =>
    c.json(await createKmsKey(c.var.deps, currentPrincipal(c), c.req.valid("json")), 201),
  );
  app.openapi(check, async (c) =>
    c.json(await testKmsKey(c.var.deps, currentPrincipal(c), c.req.valid("param").id), 200),
  );
  app.openapi(remove, async (c) =>
    c.json(await retireKmsKey(c.var.deps, currentPrincipal(c), c.req.valid("param").id), 200),
  );
}
