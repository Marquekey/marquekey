import { z } from "@hono/zod-openapi";
import { LICENSE_STATUSES } from "@marquekey/contracts/enums";
import {
  DOCUMENT_SECONDS_MAX,
  DOCUMENT_SECONDS_MIN,
  GRACE_SECONDS_MAX,
} from "@marquekey/platform/licenses/licenses.settings";
import { currentPrincipal, requireCredential } from "../infra/authz.ts";
import type { App } from "../infra/context.ts";
import { body, defineRoute, IdParam, idSchema, json, PageQuery, page, problemResponses } from "../infra/http.ts";
import { LicenseCommercial, LicenseCommercialInput } from "../license-commercial/license-commercial.schemas.ts";
import { getLicenseCommercial, putLicenseCommercial } from "./licenses.commercial.ts";
import { rotateLicenseKey, sendLicenseKey } from "./licenses.keys.ts";
import { License } from "./licenses.schemas.ts";
import {
  createLicense,
  deleteLicense,
  getLicense,
  listLicenses,
  previewDocument,
  updateLicense,
} from "./licenses.service.ts";
import { transitionLicense } from "./licenses.transitions.ts";
import { LICENSE_DELETE_BLOCKER_KINDS } from "./licenses.view.ts";

const CODE = z.string().min(1).max(64);
const DOCUMENT_SECONDS = z.number().int().min(DOCUMENT_SECONDS_MIN).max(DOCUMENT_SECONDS_MAX);
const GRACE_SECONDS = z.number().int().min(0).max(GRACE_SECONDS_MAX);

const OverridesInput = z
  .strictObject({
    featuresAdd: z.array(CODE).max(256).optional(),
    featuresRemove: z.array(CODE).max(256).optional(),
    limits: z.record(CODE, z.number().int().min(0).max(Number.MAX_SAFE_INTEGER)).optional(),
    maxActivations: z.number().int().min(1).nullable().optional(),
    documentSeconds: DOCUMENT_SECONDS.nullable().optional(),
    graceSeconds: GRACE_SECONDS.nullable().optional(),
  })
  .openapi("LicenseOverridesInput");

const Metadata = z.record(z.string().min(1).max(64), z.unknown());

const LicenseDetail = License.extend({
  issuerKid: z.string().nullable(),
  deletable: z.boolean().openapi({ description: "Nothing holds the license, so it can be deleted." }),
  deleteBlockedBy: z.array(z.enum(LICENSE_DELETE_BLOCKER_KINDS)).openapi({
    description:
      "What holds the license: activations or issued documents (license_has_activations), or orders, subscriptions, trials, usage, downloads and simulator runs (license_in_use). Empty when it can be deleted.",
  }),
  effective: z
    .object({
      features: z.array(z.string()),
      limits: z.record(z.string(), z.number()),
      maxActivations: z.number().int(),
      documentSeconds: z.number().int(),
      graceSeconds: z.number().int(),
    })
    .nullable(),
}).openapi("LicenseDetail");

const LicenseKeyOneTimeSecret = z
  .object({ license: License, licenseKey: z.string() })
  .openapi("LicenseKeyOneTimeSecret", { description: "The key is shown only in this response." });

const DocumentPreview = z
  .object({
    claims: z.record(z.string(), z.unknown()),
    src: z.string(),
    lifeSeconds: z.object({ online: z.number().int(), offline: z.number().int() }),
    termsDigest: z.string(),
    issuerActive: z.boolean(),
    clamped: z.array(z.object({ limit: z.string(), requested: z.number().nullable(), signed: z.number() })),
  })
  .openapi("LicenseDocumentPreview");

const ListQuery = PageQuery.extend({
  productId: idSchema().optional(),
  planId: idSchema().optional(),
  customerId: idSchema().optional(),
  status: z.enum(LICENSE_STATUSES).optional(),
  q: z.string().max(200).optional(),
  expiringWithinDays: z.coerce.number().int().min(0).max(3_650).optional(),
  overLimit: z
    .enum(["true", "false"])
    .transform((value) => value === "true")
    .optional(),
});

const list = defineRoute({
  method: "get",
  path: "/v1/licenses",
  operationId: "licenses.list",
  policy: requireCredential,
  request: { query: ListQuery },
  responses: { 200: json(page(License)), ...problemResponses },
});

const create = defineRoute({
  method: "post",
  path: "/v1/licenses",
  operationId: "licenses.create",
  policy: requireCredential,
  secrets: ["licenseKey"],
  request: body(
    z
      .strictObject({
        planId: idSchema(),
        customerId: idSchema(),
        term: z.enum(["fixed", "perpetual"]).optional(),
        contractEndsAt: z.iso.datetime({ offset: true }).optional(),
        overrides: OverridesInput.optional(),
        metadata: Metadata.nullable().optional(),
        sendKey: z.boolean().optional(),
        commercial: LicenseCommercialInput.optional(),
      })
      .openapi("LicenseInput", {
        example: { planId: "plan_01J...", customerId: "cus_01J...", contractEndsAt: "2027-01-01T00:00:00Z" },
      }),
  ),
  responses: { 201: json(LicenseKeyOneTimeSecret), ...problemResponses },
});

const get = defineRoute({
  method: "get",
  path: "/v1/licenses/{id}",
  operationId: "licenses.get",
  policy: requireCredential,
  request: { params: IdParam },
  responses: { 200: json(LicenseDetail), ...problemResponses },
});

const update = defineRoute({
  method: "patch",
  path: "/v1/licenses/{id}",
  operationId: "licenses.update",
  policy: requireCredential,
  request: {
    params: IdParam,
    ...body(
      z
        .strictObject({
          planId: idSchema().optional(),
          contractEndsAt: z.iso.datetime({ offset: true }).optional(),
          overrides: OverridesInput.optional(),
          metadata: Metadata.nullable().optional(),
        })
        .openapi("LicensePatch"),
    ),
  },
  responses: { 200: json(License), ...problemResponses },
});

const remove = defineRoute({
  method: "delete",
  path: "/v1/licenses/{id}",
  operationId: "licenses.delete",
  policy: requireCredential,
  request: { params: IdParam },
  responses: { 204: { description: "Deleted" }, ...problemResponses },
});

const suspend = defineRoute({
  method: "post",
  path: "/v1/licenses/{id}/suspend",
  operationId: "licenses.suspend",
  policy: requireCredential,
  request: { params: IdParam },
  responses: { 200: json(License), ...problemResponses },
});

const resume = defineRoute({
  method: "post",
  path: "/v1/licenses/{id}/resume",
  operationId: "licenses.resume",
  policy: requireCredential,
  request: { params: IdParam },
  responses: { 200: json(License), ...problemResponses },
});

const rotateKey = defineRoute({
  method: "post",
  path: "/v1/licenses/{id}/rotate-key",
  operationId: "licenses.rotateKey",
  policy: requireCredential,
  secrets: ["licenseKey"],
  request: { params: IdParam },
  responses: { 200: json(LicenseKeyOneTimeSecret), ...problemResponses },
});

const sendKey = defineRoute({
  method: "post",
  path: "/v1/licenses/{id}/send-key",
  operationId: "licenses.sendKey",
  policy: requireCredential,
  request: { params: IdParam },
  responses: {
    200: json(z.object({ license: License, sentTo: z.array(z.string()) }).openapi("LicenseKeySent")),
    ...problemResponses,
  },
});

const document = defineRoute({
  method: "get",
  path: "/v1/licenses/{id}/document",
  operationId: "licenses.document",
  policy: requireCredential,
  request: { params: IdParam },
  responses: { 200: json(DocumentPreview), ...problemResponses },
});

const getCommercial = defineRoute({
  method: "get",
  path: "/v1/licenses/{id}/commercial",
  operationId: "licenses.getCommercial",
  policy: requireCredential,
  request: { params: IdParam },
  responses: { 200: json(LicenseCommercial), ...problemResponses },
});

const putCommercial = defineRoute({
  method: "put",
  path: "/v1/licenses/{id}/commercial",
  operationId: "licenses.putCommercial",
  policy: requireCredential,
  request: { params: IdParam, ...body(LicenseCommercialInput) },
  responses: { 200: json(LicenseCommercial), ...problemResponses },
});

export function registerRoutes(app: App) {
  app.openapi(list, async (c) =>
    c.json(await listLicenses(c.var.deps, currentPrincipal(c), c.req.valid("query")), 200),
  );
  app.openapi(create, async (c) =>
    c.json(await createLicense(c.var.deps, currentPrincipal(c), c.req.valid("json")), 201),
  );
  app.openapi(get, async (c) =>
    c.json(await getLicense(c.var.deps, currentPrincipal(c), c.req.valid("param").id), 200),
  );
  app.openapi(update, async (c) =>
    c.json(await updateLicense(c.var.deps, currentPrincipal(c), c.req.valid("param").id, c.req.valid("json")), 200),
  );
  app.openapi(remove, async (c) => {
    await deleteLicense(c.var.deps, currentPrincipal(c), c.req.valid("param").id);
    return c.body(null, 204);
  });
  app.openapi(suspend, async (c) =>
    c.json(await transitionLicense(c.var.deps, currentPrincipal(c), c.req.valid("param").id, "suspend"), 200),
  );
  app.openapi(resume, async (c) =>
    c.json(await transitionLicense(c.var.deps, currentPrincipal(c), c.req.valid("param").id, "resume"), 200),
  );
  app.openapi(rotateKey, async (c) =>
    c.json(await rotateLicenseKey(c.var.deps, currentPrincipal(c), c.req.valid("param").id), 200),
  );
  app.openapi(sendKey, async (c) =>
    c.json(await sendLicenseKey(c.var.deps, currentPrincipal(c), c.req.valid("param").id), 200),
  );
  app.openapi(getCommercial, async (c) =>
    c.json(await getLicenseCommercial(c.var.deps, currentPrincipal(c), c.req.valid("param").id), 200),
  );
  app.openapi(putCommercial, async (c) =>
    c.json(
      await putLicenseCommercial(c.var.deps, currentPrincipal(c), c.req.valid("param").id, c.req.valid("json")),
      200,
    ),
  );
  app.openapi(document, async (c) =>
    c.json(await previewDocument(c.var.deps, currentPrincipal(c), c.req.valid("param").id), 200),
  );
}
