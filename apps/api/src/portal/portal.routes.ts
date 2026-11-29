import { z } from "@hono/zod-openapi";
import { ACTIVATION_STATUSES, LICENSE_STATUSES } from "@marquekey/contracts/enums";
import { OFFLINE_REQUEST_KINDS } from "@marquekey/db/activations";
import { LICENSE_CHANNELS } from "@marquekey/db/license-commercial";
import { ORDER_KINDS, ORDER_STATUSES } from "@marquekey/db/orders";
import { LICENSE_TERMS } from "@marquekey/db/plans";
import { INTERVALS } from "@marquekey/db/store-settings";
import { SUBSCRIPTION_STATUSES } from "@marquekey/db/subscriptions";
import { FORMAT_LIMITS } from "@marquekey/format/schemas";
import {
  PortalReseller,
  PortalResellerCertificate,
  ResellerRequestInput,
} from "../enterprise/resellers/resellers.schemas.ts";
import { PUBLIC } from "../infra/authz.ts";
import type { App } from "../infra/context.ts";
import { body, defineRoute, IdParam, idSchema, json, PageQuery, page, problemResponses } from "../infra/http.ts";
import { deactivatePortalActivation, downloadPortalBundle, listPortalActivations } from "./portal.activations.ts";
import {
  type ExtensionInput,
  listPortalInvoices,
  openBillingPortal,
  startPerpetualExtension,
  startRenewal,
  startSupportCheckout,
} from "./portal.billing.ts";
import { type ChangeInput, changeSubscription, previewChange } from "./portal.change.ts";
import { createPortalBatch, uploadPortalOffline } from "./portal.offline.ts";
import { PortalChangeOptions, portalChangeOptions } from "./portal.options.ts";
import { portalRequest } from "./portal.request.ts";
import { listPortalResellers, openResellerBilling, uploadPortalResellerRequest } from "./portal.resellers.ts";
import { getPortalLicense, listPortalLicenses, rotatePortalKey, sendPortalKey } from "./portal.service.ts";
import { DisputeInput, disputePortalPeriod, PortalUsage, portalUsage } from "./portal.usage.ts";

const COUNT = z.number().int().min(1).max(2_147_483_647);
const SUPPORT_LEVEL = z
  .string()
  .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/)
  .min(2)
  .max(40);
const ADDONS = z.array(z.strictObject({ addonId: idSchema(), units: COUNT })).max(256);

const PortalSubscription = z
  .object({
    status: z.enum(SUBSCRIPTION_STATUSES),
    currentPeriodEnd: z.string().nullable(),
    cancelAtPeriodEnd: z.boolean(),
    lastPaymentError: z.string().nullable(),
    lastPaymentFailedAt: z.string().nullable(),
  })
  .openapi("PortalSubscription");

const PortalLicense = z
  .object({
    id: z.string(),
    product: z.object({ id: z.string(), slug: z.string(), name: z.string() }),
    customer: z.object({ id: z.string(), name: z.string() }),
    planName: z.string(),
    storePlanId: z.string().nullable(),
    term: z.enum(LICENSE_TERMS),
    status: z.enum(LICENSE_STATUSES),
    keyPrefix: z.string().nullable(),
    maxActivations: z.number().int(),
    scheduledMaxActivations: z.number().int().nullable(),
    paidThroughAt: z.string().nullable(),
    contractEndsAt: z.string().nullable(),
    channel: z.enum(LICENSE_CHANNELS),
    interval: z.enum(INTERVALS).nullable(),
    priceAmount: z.number().int().nullable(),
    currency: z.string(),
    supportLevel: z.string(),
    supportAmount: z.number().int(),
    addons: z.record(z.string(), z.number().int()),
    subscription: PortalSubscription.nullable(),
    supportSubscription: PortalSubscription.nullable(),
    scheduledChange: z
      .object({
        effectiveAt: z.string(),
        instances: z.number().int(),
        storePlanId: z.string().nullable(),
        interval: z.string().nullable(),
        supportLevel: z.string(),
      })
      .nullable(),
    isManager: z.boolean(),
    canChange: z.boolean(),
    canAddSupport: z.boolean(),
    canExtend: z.boolean(),
    canRenew: z.boolean(),
    canUpgrade: z.boolean(),
    canCreateActivationLink: z.boolean(),
    canManageBilling: z.boolean(),
    canUploadOffline: z.boolean(),
    canActivateOffline: z.boolean(),
    canDeactivateOffline: z.boolean(),
    canDownloadBundle: z.boolean(),
    canDownload: z.boolean(),
  })
  .openapi("PortalLicense");

const PortalLicenseDetail = PortalLicense.extend({
  placesInUse: z.number().int(),
  features: z.array(z.object({ code: z.string(), label: z.string() })),
  limits: z.array(z.object({ code: z.string(), label: z.string(), unit: z.string().nullable(), max: z.number() })),
  usage: z
    .object({
      from: z.string(),
      to: z.string(),
      current: z.record(z.string(), z.number()),
      maxObserved: z.record(z.string(), z.number()),
    })
    .nullable(),
}).openapi("PortalLicenseDetail");

const PortalActivation = z
  .object({
    id: z.string(),
    licenseId: z.string(),
    status: z.enum(ACTIVATION_STATUSES),
    hostname: z.string().nullable(),
    version: z.string().nullable(),
    isOffline: z.boolean(),
    firstSeenAt: z.string(),
    lastSeenAt: z.string(),
    documentExpiresAt: z.string().nullable(),
    deactivatedAt: z.string().nullable(),
    holdsPlace: z.boolean(),
    usage: z.record(z.string(), z.number()).nullable(),
    usageReportedAt: z.string().nullable(),
  })
  .openapi("PortalActivation");

const PortalInvoice = z
  .object({
    id: z.string(),
    number: z.string().nullable(),
    status: z.string().nullable(),
    amount: z.number().int(),
    currency: z.string(),
    createdAt: z.string(),
    hostedUrl: z.string().nullable(),
    pdfUrl: z.string().nullable(),
  })
  .openapi("PortalInvoice");

const ChangeRequest = z
  .strictObject({
    storePlanId: idSchema().optional(),
    features: z.array(z.string().min(1).max(64)).min(1).max(256).optional(),
    interval: z.enum(INTERVALS).optional(),
    instances: COUNT.optional(),
    addons: ADDONS.optional(),
    supportLevel: SUPPORT_LEVEL.optional(),
  })
  .openapi("PortalSubscriptionChange", { example: { instances: 3 } });

const ChangePreview = z
  .object({
    direction: z.enum(["up", "down"]),
    amountDueNow: z.number().int(),
    newIntervalAmount: z.number().int(),
    currency: z.string(),
    effectiveAt: z.string(),
    nextRenewalAt: z.string(),
  })
  .openapi("PortalSubscriptionPreview");

const PortalOrder = z
  .object({
    id: z.string(),
    kind: z.enum(ORDER_KINDS),
    status: z.enum(ORDER_STATUSES),
    amount: z.number().int(),
    currency: z.string(),
    licenseId: z.string().nullable(),
    effectiveAt: z.string().nullable(),
    createdAt: z.string(),
    paidAt: z.string().nullable(),
  })
  .openapi("PortalOrder");

const PortalCheckout = z
  .object({ orderId: z.string(), url: z.string(), expiresAt: z.string() })
  .openapi("PortalCheckout");

const SupportRequest = z
  .strictObject({ supportLevel: SUPPORT_LEVEL })
  .openapi("PortalSupportPurchase", { example: { supportLevel: "priority" } });

const ExtensionRequest = z
  .strictObject({ instances: COUNT, addons: ADDONS.default([]) })
  .openapi("PortalPerpetualExtension", { example: { instances: 3, addons: [] } });

const licensesRoute = defineRoute({
  method: "get",
  path: "/v1/portal/licenses",
  operationId: "portal.licenses",
  policy: PUBLIC,
  request: { query: PageQuery.extend({ product: z.string().min(1).max(64).optional() }) },
  responses: { 200: json(page(PortalLicense)), ...problemResponses },
});

const licenseRoute = defineRoute({
  method: "get",
  path: "/v1/portal/licenses/{id}",
  operationId: "portal.license",
  policy: PUBLIC,
  request: { params: IdParam },
  responses: { 200: json(PortalLicenseDetail), ...problemResponses },
});

const changeOptionsRoute = defineRoute({
  method: "get",
  path: "/v1/portal/licenses/{id}/change-options",
  operationId: "portal.changeOptions",
  policy: PUBLIC,
  request: { params: IdParam },
  responses: { 200: json(PortalChangeOptions), ...problemResponses },
});

const activationsRoute = defineRoute({
  method: "get",
  path: "/v1/portal/licenses/{id}/activations",
  operationId: "portal.activations",
  policy: PUBLIC,
  request: { params: IdParam, query: PageQuery },
  responses: { 200: json(page(PortalActivation)), ...problemResponses },
});

const deactivateRoute = defineRoute({
  method: "post",
  path: "/v1/portal/activations/{id}/deactivate",
  operationId: "portal.deactivate",
  policy: PUBLIC,
  request: { params: IdParam },
  responses: { 200: json(PortalActivation), ...problemResponses },
});

const bundleRoute = defineRoute({
  method: "post",
  path: "/v1/portal/activations/{id}/bundle",
  operationId: "portal.bundle",
  policy: PUBLIC,
  request: { params: IdParam },
  responses: {
    200: { description: "The bundle of the activation", content: { "text/plain": { schema: z.string() } } },
    ...problemResponses,
  },
});

const OfflineUpload = z
  .strictObject({ request: z.string().min(1).max(FORMAT_LIMITS.jwsBytes) })
  .openapi("PortalOfflineUpload", { example: { request: "<contents of the request file>" } });

const OfflineAnswer = z
  .object({
    kind: z.enum(OFFLINE_REQUEST_KINDS),
    activationId: z.string().nullable(),
    bundle: z.string().nullable(),
    renewAfter: z.string().nullable(),
  })
  .openapi("PortalOfflineAnswer");

const offlineRoute = defineRoute({
  method: "post",
  path: "/v1/portal/licenses/{id}/offline",
  operationId: "portal.offline",
  policy: PUBLIC,
  secrets: ["request"],
  request: { params: IdParam, ...body(OfflineUpload) },
  responses: { 200: json(OfflineAnswer), ...problemResponses },
});

const OfflineBatchUpload = z.strictObject({ file: z.string().min(1) }).openapi("PortalBatchUpload", {
  example: { file: "eyJhbGciOiJFZERTQSIsInR5cCI6ImFjdGl2YXRpb24tcmVxdWVzdCtqd3QifQ.e30.c2ln\n" },
});

const OfflineBatch = z
  .object({
    id: z.string(),
    productId: z.string(),
    requestCount: z.number().int(),
    okCount: z.number().int(),
    errorCount: z.number().int(),
    createdAt: z.string(),
    output: z.string(),
  })
  .openapi("PortalBatch");

const offlineBatchRoute = defineRoute({
  method: "post",
  path: "/v1/portal/licenses/{id}/offline/batches",
  operationId: "portal.offlineBatch",
  policy: PUBLIC,
  secrets: ["file"],
  request: { params: IdParam, ...body(OfflineBatchUpload) },
  responses: { 200: json(OfflineBatch), ...problemResponses },
});

const rotateKeyRoute = defineRoute({
  method: "post",
  path: "/v1/portal/licenses/{id}/rotate-key",
  operationId: "portal.rotateKey",
  policy: PUBLIC,
  request: { params: IdParam },
  responses: { 200: json(z.object({ sentTo: z.array(z.string()) })), ...problemResponses },
});

const renewRoute = defineRoute({
  method: "post",
  path: "/v1/portal/licenses/{id}/renew",
  operationId: "portal.renew",
  policy: PUBLIC,
  request: { params: IdParam },
  responses: { 200: json(PortalCheckout), ...problemResponses },
});

const sendKeyRoute = defineRoute({
  method: "post",
  path: "/v1/portal/licenses/{id}/send-key",
  operationId: "portal.sendKey",
  policy: PUBLIC,
  request: { params: IdParam },
  responses: { 200: json(z.object({ sentTo: z.array(z.string()) })), ...problemResponses },
});

const invoicesRoute = defineRoute({
  method: "get",
  path: "/v1/portal/invoices",
  operationId: "portal.invoices",
  policy: PUBLIC,
  responses: { 200: json(z.object({ data: z.array(PortalInvoice) })), ...problemResponses },
});

const billingPortalRoute = defineRoute({
  method: "post",
  path: "/v1/portal/licenses/{id}/billing-portal",
  operationId: "portal.billingPortal",
  policy: PUBLIC,
  request: { params: IdParam },
  responses: { 200: json(z.object({ url: z.string() })), ...problemResponses },
});

const previewRoute = defineRoute({
  method: "post",
  path: "/v1/portal/licenses/{id}/subscription/preview",
  operationId: "portal.previewChange",
  policy: PUBLIC,
  request: { params: IdParam, ...body(ChangeRequest) },
  responses: { 200: json(ChangePreview), ...problemResponses },
});

const changeRoute = defineRoute({
  method: "post",
  path: "/v1/portal/licenses/{id}/subscription/change",
  operationId: "portal.change",
  policy: PUBLIC,
  request: { params: IdParam, ...body(ChangeRequest) },
  responses: { 200: json(PortalOrder), ...problemResponses },
});

const supportRoute = defineRoute({
  method: "post",
  path: "/v1/portal/licenses/{id}/support",
  operationId: "portal.support",
  policy: PUBLIC,
  request: { params: IdParam, ...body(SupportRequest) },
  responses: { 200: json(PortalCheckout), ...problemResponses },
});

const extensionRoute = defineRoute({
  method: "post",
  path: "/v1/portal/licenses/{id}/extension",
  operationId: "portal.extension",
  policy: PUBLIC,
  request: { params: IdParam, ...body(ExtensionRequest) },
  responses: { 200: json(PortalCheckout), ...problemResponses },
});

const usageRoute = defineRoute({
  method: "get",
  path: "/v1/portal/licenses/{id}/usage",
  operationId: "portal.usage",
  policy: PUBLIC,
  request: { params: IdParam },
  responses: { 200: json(PortalUsage), ...problemResponses },
});

const disputeUsageRoute = defineRoute({
  method: "post",
  path: "/v1/portal/usage-periods/{id}/dispute",
  operationId: "portal.disputeUsage",
  policy: PUBLIC,
  request: { params: IdParam, ...body(DisputeInput) },
  responses: { 200: json(PortalUsage), ...problemResponses },
});

const resellersList = defineRoute({
  method: "get",
  path: "/v1/portal/resellers",
  operationId: "portal.resellers",
  policy: PUBLIC,
  responses: { 200: json(z.object({ data: z.array(PortalReseller) })), ...problemResponses },
});

const resellerRequest = defineRoute({
  method: "post",
  path: "/v1/portal/resellers/{id}/certificate-request",
  operationId: "portal.resellerRequest",
  policy: PUBLIC,
  request: { params: IdParam, ...body(ResellerRequestInput) },
  responses: { 200: json(PortalResellerCertificate), ...problemResponses },
});

const resellerBilling = defineRoute({
  method: "post",
  path: "/v1/portal/resellers/{id}/billing-portal",
  operationId: "portal.resellerBilling",
  policy: PUBLIC,
  request: { params: IdParam },
  responses: { 200: json(z.object({ url: z.string() })), ...problemResponses },
});

export function registerRoutes(app: App) {
  app.openapi(resellersList, async (c) => c.json(await listPortalResellers(c.var.deps, portalRequest(c)), 200));
  app.openapi(resellerRequest, async (c) =>
    c.json(
      await uploadPortalResellerRequest(
        c.var.deps,
        portalRequest(c, true),
        c.req.valid("param").id,
        c.req.valid("json").request,
      ),
      200,
    ),
  );
  app.openapi(resellerBilling, async (c) =>
    c.json(await openResellerBilling(c.var.deps, portalRequest(c, true), c.req.valid("param").id), 200),
  );
  app.openapi(licensesRoute, async (c) =>
    c.json(await listPortalLicenses(c.var.deps, portalRequest(c), c.req.valid("query")), 200),
  );
  app.openapi(licenseRoute, async (c) =>
    c.json(await getPortalLicense(c.var.deps, portalRequest(c), c.req.valid("param").id), 200),
  );
  app.openapi(usageRoute, async (c) =>
    c.json(await portalUsage(c.var.deps, portalRequest(c), c.req.valid("param").id), 200),
  );
  app.openapi(disputeUsageRoute, async (c) =>
    c.json(
      await disputePortalPeriod(
        c.var.deps,
        portalRequest(c, true),
        c.req.valid("param").id,
        c.req.valid("json").message,
      ),
      200,
    ),
  );
  app.openapi(changeOptionsRoute, async (c) =>
    c.json(await portalChangeOptions(c.var.deps, portalRequest(c), c.req.valid("param").id), 200),
  );
  app.openapi(sendKeyRoute, async (c) =>
    c.json(await sendPortalKey(c.var.deps, portalRequest(c, true), c.req.valid("param").id), 200),
  );
  app.openapi(rotateKeyRoute, async (c) =>
    c.json(await rotatePortalKey(c.var.deps, portalRequest(c, true), c.req.valid("param").id), 200),
  );
  app.openapi(activationsRoute, async (c) =>
    c.json(
      await listPortalActivations(c.var.deps, portalRequest(c), c.req.valid("param").id, c.req.valid("query")),
      200,
    ),
  );
  app.openapi(deactivateRoute, async (c) =>
    c.json(await deactivatePortalActivation(c.var.deps, portalRequest(c, true), c.req.valid("param").id), 200),
  );
  app.openapi(bundleRoute, async (c) => {
    const result = await downloadPortalBundle(c.var.deps, portalRequest(c, true), c.req.valid("param").id);
    c.header("content-disposition", `attachment; filename="${result.activationId}.mkb"`);
    return c.text(result.bundle, 200);
  });
  app.openapi(offlineBatchRoute, async (c) =>
    c.json(
      await createPortalBatch(c.var.deps, portalRequest(c, true), c.req.valid("param").id, c.req.valid("json").file),
      200,
    ),
  );
  app.openapi(offlineRoute, async (c) =>
    c.json(
      await uploadPortalOffline(
        c.var.deps,
        portalRequest(c, true),
        c.req.valid("param").id,
        c.req.valid("json").request,
      ),
      200,
    ),
  );
  app.openapi(renewRoute, async (c) =>
    c.json(await startRenewal(c.var.deps, portalRequest(c, true), c.req.valid("param").id), 200),
  );
  app.openapi(invoicesRoute, async (c) => c.json(await listPortalInvoices(c.var.deps, portalRequest(c)), 200));
  app.openapi(billingPortalRoute, async (c) =>
    c.json(await openBillingPortal(c.var.deps, portalRequest(c, true), c.req.valid("param").id), 200),
  );
  app.openapi(previewRoute, async (c) => {
    const input = c.req.valid("json") as ChangeInput;
    return c.json(await previewChange(c.var.deps, portalRequest(c, true), c.req.valid("param").id, input), 200);
  });
  app.openapi(changeRoute, async (c) => {
    const input = c.req.valid("json") as ChangeInput;
    return c.json(await changeSubscription(c.var.deps, portalRequest(c, true), c.req.valid("param").id, input), 200);
  });
  app.openapi(supportRoute, async (c) =>
    c.json(
      await startSupportCheckout(c.var.deps, portalRequest(c, true), c.req.valid("param").id, c.req.valid("json")),
      200,
    ),
  );
  app.openapi(extensionRoute, async (c) => {
    const input = c.req.valid("json") as ExtensionInput;
    return c.json(
      await startPerpetualExtension(c.var.deps, portalRequest(c, true), c.req.valid("param").id, input),
      200,
    );
  });
}
