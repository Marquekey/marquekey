import { z } from "@hono/zod-openapi";
import { INSTANCE_LICENSE_STATES } from "@marquekey/db/instance";
import { FORMAT_LIMITS } from "@marquekey/format/verify";
import { currentSession, requireOperator } from "../infra/authz.ts";
import type { App } from "../infra/context.ts";
import { body, defineRoute, json, problemResponses } from "../infra/http.ts";
import {
  activateLicense,
  createOfflineRequest,
  deactivateLicense,
  installLicense,
  licenseStatus,
  refreshLicense,
} from "./license.service.ts";

const LicenseKey = z.string().trim().min(1).max(200);

const MarquekeyLicense = z
  .object({
    state: z.enum(INSTANCE_LICENSE_STATES),
    reason: z.string().nullable(),
    serverStatus: z.string().nullable(),
    license: z
      .object({
        id: z.string(),
        plan: z.string().nullable(),
        customer: z.string().nullable(),
        issuedAt: z.string(),
        expiresAt: z.string(),
        graceUntil: z.string(),
        features: z.array(z.string()),
        limits: z.record(z.string(), z.number()),
      })
      .nullable(),
    upgradeUrl: z.string(),
  })
  .openapi("MarquekeyLicense");

const OfflineRequest = z
  .object({ kind: z.enum(["activation", "refresh"]), request: z.string() })
  .openapi("MarquekeyLicenseOfflineRequest");

const get = defineRoute({
  method: "get",
  path: "/v1/marquekey-license",
  operationId: "marquekeyLicense.get",
  policy: requireOperator,
  responses: { 200: json(MarquekeyLicense), ...problemResponses },
});

const activate = defineRoute({
  method: "post",
  path: "/v1/marquekey-license/activate",
  operationId: "marquekeyLicense.activate",
  policy: requireOperator,
  secrets: ["licenseKey"],
  request: body(
    z
      .strictObject({ licenseKey: LicenseKey })
      .openapi("MarquekeyLicenseActivation", { example: { licenseKey: "mk_lic_live_example-license-key" } }),
  ),
  responses: { 200: json(MarquekeyLicense), ...problemResponses },
});

const install = defineRoute({
  method: "post",
  path: "/v1/marquekey-license/install",
  operationId: "marquekeyLicense.install",
  policy: requireOperator,
  request: body(
    z
      .strictObject({ bundle: z.string().trim().min(1).max(FORMAT_LIMITS.bundleBytes) })
      .openapi("MarquekeyLicenseFile", { example: { bundle: "example-license-file" } }),
  ),
  responses: { 200: json(MarquekeyLicense), ...problemResponses },
});

const offlineRequest = defineRoute({
  method: "post",
  path: "/v1/marquekey-license/offline-request",
  operationId: "marquekeyLicense.offlineRequest",
  policy: requireOperator,
  secrets: ["licenseKey"],
  request: body(
    z
      .strictObject({ licenseKey: LicenseKey.optional() })
      .openapi("MarquekeyLicenseOfflineInput", { example: { licenseKey: "mk_lic_live_example-license-key" } }),
  ),
  responses: { 200: json(OfflineRequest), ...problemResponses },
});

const refresh = defineRoute({
  method: "post",
  path: "/v1/marquekey-license/refresh",
  operationId: "marquekeyLicense.refresh",
  policy: requireOperator,
  responses: { 200: json(MarquekeyLicense), ...problemResponses },
});

const deactivate = defineRoute({
  method: "post",
  path: "/v1/marquekey-license/deactivate",
  operationId: "marquekeyLicense.deactivate",
  policy: requireOperator,
  responses: { 200: json(MarquekeyLicense), ...problemResponses },
});

export function registerRoutes(app: App) {
  app.openapi(get, async (c) => c.json(await licenseStatus(c.var.deps), 200));
  app.openapi(activate, async (c) =>
    c.json(await activateLicense(c.var.deps, { type: "user", id: currentSession(c).userId }, c.req.valid("json")), 200),
  );
  app.openapi(install, async (c) =>
    c.json(await installLicense(c.var.deps, { type: "user", id: currentSession(c).userId }, c.req.valid("json")), 200),
  );
  app.openapi(offlineRequest, async (c) => c.json(await createOfflineRequest(c.var.deps, c.req.valid("json")), 200));
  app.openapi(refresh, async (c) => c.json(await refreshLicense(c.var.deps, "manual"), 200));
  app.openapi(deactivate, async (c) =>
    c.json(await deactivateLicense(c.var.deps, { type: "user", id: currentSession(c).userId }), 200),
  );
}
