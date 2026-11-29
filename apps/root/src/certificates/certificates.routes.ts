import { z } from "@hono/zod-openapi";
import { ceilingFeaturesSchema, FORMAT_LIMITS, issuerNameSchema, limitsSchema } from "@marquekey/format/schemas";
import { SETTINGS } from "@marquekey/platform/trust/trust.settings";
import { UNLIMITED_ACTIVATIONS } from "@marquekey/root-signing";
import type { App } from "../infra/context.ts";
import { body, defineRoute, json, problemResponses } from "../infra/http.ts";
import { certificateFile, listCertificates, setCertificateClient, signCertificate } from "./certificates.service.ts";

const JWS_MAX_BYTES = FORMAT_LIMITS.jwsBytes;
const CERTIFICATE_LIST_MAX = 200;
const CERTIFICATE_LIST_DEFAULT = 100;

const ClientId = z.string().min(1).max(64);
const IdParam = z.object({ id: z.string().min(1).max(64) });

const Ceiling = z.strictObject({
  features: ceilingFeaturesSchema,
  limits: limitsSchema,
  mac: z.number().int().min(1).max(UNLIMITED_ACTIVATIONS),
});

const SignInput = z.strictObject({
  rootKid: z.string().min(1).max(64),
  clientId: ClientId.nullable(),
  request: z.string().min(1).max(JWS_MAX_BYTES),
  name: issuerNameSchema.pipe(z.string().trim().min(1)).optional(),
  days: SETTINGS["issuer.certificateDays"].schema,
  graceDays: SETTINGS["issuer.certificateGraceDays"].schema,
  maxDocumentDays: SETTINGS["issuer.maxDocumentDays"].schema,
  ceiling: Ceiling.optional(),
});

const SignedCertificate = z.object({
  id: z.string(),
  clientId: z.string().nullable(),
  certificate: z.string(),
  sub: z.string(),
  productId: z.string(),
  mode: z.enum(["test", "live"]),
  nbf: z.string(),
  exp: z.string(),
});

const CertificateView = z.object({
  id: z.string(),
  rootKid: z.string(),
  productId: z.string(),
  mode: z.enum(["test", "live"]),
  clientId: z.string().nullable(),
  sub: z.string(),
  name: z.string().nullable(),
  cap: z.array(z.string()),
  features: z.array(z.string()),
  limits: z.record(z.string(), z.number()),
  mac: z.number(),
  maxDocumentDays: z.number(),
  nbf: z.string(),
  exp: z.string(),
  createdAt: z.string(),
});

const list = defineRoute(
  { user: true },
  {
    method: "get",
    path: "/v1/certificates",
    request: {
      query: z.object({
        limit: z.coerce.number().int().min(1).max(CERTIFICATE_LIST_MAX).default(CERTIFICATE_LIST_DEFAULT),
      }),
    },
    responses: { 200: json(z.array(CertificateView)), ...problemResponses },
  },
);

const sign = defineRoute(
  { user: true },
  {
    method: "post",
    path: "/v1/certificates",
    request: body(SignInput),
    responses: { 201: json(SignedCertificate), ...problemResponses },
  },
);

const assignClient = defineRoute(
  { user: true },
  {
    method: "put",
    path: "/v1/certificates/{id}/client",
    request: { params: IdParam, ...body(z.strictObject({ clientId: ClientId })) },
    responses: { 200: json(CertificateView), ...problemResponses },
  },
);

const file = defineRoute(
  { user: true },
  {
    method: "get",
    path: "/v1/certificates/{id}/file",
    request: { params: IdParam },
    responses: { 200: { description: "The certificate as a file to upload to the server" }, ...problemResponses },
  },
);

export function registerCertificates(app: App) {
  app.openapi(list, async (c) => c.json(await listCertificates(c.var.deps, c.req.valid("query")), 200));
  app.openapi(sign, async (c) => c.json(await signCertificate(c.var.deps, c.var.user, c.req.valid("json")), 201));
  app.openapi(assignClient, async (c) =>
    c.json(await setCertificateClient(c.var.deps, c.req.valid("param").id, c.req.valid("json").clientId), 200),
  );
  app.openapi(file, async (c) => {
    const { name, token } = await certificateFile(c.var.deps, c.req.valid("param").id);
    return c.body(token, 200, {
      "content-type": "application/jwt",
      "content-disposition": `attachment; filename="${name}"`,
      "x-content-type-options": "nosniff",
    });
  });
}
