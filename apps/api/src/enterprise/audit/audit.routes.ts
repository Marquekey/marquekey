import { z } from "@hono/zod-openapi";
import { AUDIT_EXPORT_FORMATS, AUDIT_EXPORT_STATUSES } from "@marquekey/db/enterprise/audit";
import { defineMessage } from "@marquekey/i18n";
import { currentPrincipal, requireCredential } from "../../infra/authz.ts";
import type { App } from "../../infra/context.ts";
import { body, defineRoute, IdParam, idSchema, json, PageQuery, page, problemResponses } from "../../infra/http.ts";
import { verifyChain } from "./audit.chain.ts";
import { downloadExport, listExports, requestExport } from "./audit.exports.ts";
import { getAuditSettings, updateAuditSettings } from "./audit.preferences.ts";
import { searchEvents } from "./audit.search.ts";

const ACTION_PREFIX = /^[a-z][a-z0-9_.]*\*?$/;

const Event = z
  .object({
    id: z.string(),
    at: z.string(),
    mode: z.string().nullable(),
    productId: z.string().nullable(),
    actorType: z.string(),
    actorId: z.string().nullable(),
    action: z.string(),
    licenseId: z.string().nullable(),
    customerId: z.string().nullable(),
    resellerId: z.string().nullable(),
    requestId: z.string().nullable(),
    data: z.record(z.string(), z.unknown()),
  })
  .openapi("AuditEvent");

const Filters = z.object({
  actorId: z.string().max(64).optional(),
  action: z.string().max(100).regex(ACTION_PREFIX).optional(),
  productId: idSchema().optional(),
  mode: z.string().max(40).optional(),
  licenseId: idSchema().optional(),
  customerId: idSchema().optional(),
  resellerId: z.string().max(64).optional(),
  from: z.iso.datetime({ offset: true }).optional(),
  to: z.iso.datetime({ offset: true }).optional(),
  q: z.string().min(1).max(100).optional(),
  data: z.string().min(2).max(1000).optional(),
});

const ExportFilters = z
  .strictObject({
    ...Filters.shape,
    productId: z.string().max(64).optional(),
    licenseId: z.string().max(64).optional(),
    customerId: z.string().max(64).optional(),
  })
  .openapi("AuditExportFilters");

const AuditExport = z
  .object({
    id: z.string(),
    format: z.enum(AUDIT_EXPORT_FORMATS),
    status: z.enum(AUDIT_EXPORT_STATUSES),
    filters: z.record(z.string(), z.unknown()),
    sha256: z.string().nullable(),
    expiresAt: z.string(),
    requestedBy: z.string(),
    createdAt: z.string(),
  })
  .openapi("AuditExport");

const Settings = z
  .object({
    retentionDays: z.number().int(),
    hashChainEnabled: z.boolean(),
    communityRetentionDays: z.number().int(),
    maxRetentionDays: z.number().int(),
    effectiveRetentionDays: z.number().int().nullable(),
    chainLastDay: z.string().nullable(),
    chainDays: z.number().int(),
  })
  .openapi("AuditSettings");

const Verification = z
  .object({
    ok: z.boolean(),
    from: z.string().nullable(),
    to: z.string().nullable(),
    daysChecked: z.number().int(),
    daysUnverifiable: z.number().int(),
    brokenDay: z.string().nullable(),
    reason: z.enum(["link", "hash", "count"]).nullable(),
  })
  .openapi("AuditChainVerification");

const day = z.iso.date();

const search = defineRoute({
  method: "get",
  path: "/v1/events/search",
  operationId: "events.search",
  policy: requireCredential,
  capability: "audit.advanced",
  description:
    "Advanced search over the audit: filters by actor, action prefix, product, mode, license, customer, reseller, dates, text in data and JSON containment in data.",
  request: { query: PageQuery.extend(Filters.shape) },
  responses: { 200: json(page(Event)), ...problemResponses },
});

const getSettings = defineRoute({
  method: "get",
  path: "/v1/audit/settings",
  operationId: "audit.getSettings",
  policy: requireCredential,
  capability: "audit.advanced",
  whenLocked: "open",
  responses: { 200: json(Settings), ...problemResponses },
});

const updateSettings = defineRoute({
  method: "patch",
  path: "/v1/audit/settings",
  operationId: "audit.updateSettings",
  policy: requireCredential,
  capability: "audit.advanced",
  request: body(
    z
      .strictObject({ retentionDays: z.number().int().min(1).optional(), hashChainEnabled: z.boolean().optional() })
      .refine(
        (value) => Object.values(value).some((field) => field !== undefined),
        defineMessage("nothing to update").id,
      )
      .openapi("AuditSettingsPatch", { example: { retentionDays: 1095, hashChainEnabled: true } }),
  ),
  responses: { 200: json(Settings), ...problemResponses },
});

const createExport = defineRoute({
  method: "post",
  path: "/v1/audit/exports",
  operationId: "audit.createExport",
  policy: requireCredential,
  capability: "audit.advanced",
  description: "Needs a recent proof of identity from a dashboard session. The file is built by a job.",
  request: body(
    z
      .strictObject({ format: z.enum(AUDIT_EXPORT_FORMATS), filters: ExportFilters.default({}) })
      .openapi("AuditExportInput", { example: { format: "jsonl", filters: { action: "license." } } }),
  ),
  responses: { 201: json(AuditExport), ...problemResponses },
});

const listExportsRoute = defineRoute({
  method: "get",
  path: "/v1/audit/exports",
  operationId: "audit.listExports",
  policy: requireCredential,
  capability: "audit.advanced",
  whenLocked: "open",
  request: { query: PageQuery },
  responses: { 200: json(page(AuditExport)), ...problemResponses },
});

const download = defineRoute({
  method: "get",
  path: "/v1/audit/exports/{id}/download",
  operationId: "audit.downloadExport",
  policy: requireCredential,
  capability: "audit.advanced",
  whenLocked: "open",
  description:
    "The decrypted file while the export is ready and not expired. Its SHA-256 is in the x-content-sha256 header.",
  request: { params: IdParam },
  responses: { 200: { description: "JSON Lines or CSV with the events and the chain hashes" }, ...problemResponses },
});

const verify = defineRoute({
  method: "get",
  path: "/v1/audit/chain/verify",
  operationId: "audit.verifyChain",
  policy: requireCredential,
  capability: "audit.advanced",
  request: { query: z.object({ from: day.optional(), to: day.optional() }) },
  responses: { 200: json(Verification), ...problemResponses },
});

export function registerRoutes(app: App) {
  app.openapi(search, async (c) =>
    c.json(await searchEvents(c.var.deps, currentPrincipal(c), c.req.valid("query")), 200),
  );
  app.openapi(getSettings, async (c) => c.json(await getAuditSettings(c.var.deps, currentPrincipal(c)), 200));
  app.openapi(updateSettings, async (c) =>
    c.json(await updateAuditSettings(c.var.deps, currentPrincipal(c), c.req.valid("json")), 200),
  );
  app.openapi(createExport, async (c) => {
    const { format, filters } = c.req.valid("json");
    return c.json(await requestExport(c.var.deps, currentPrincipal(c), { format, filters }), 201);
  });
  app.openapi(listExportsRoute, async (c) =>
    c.json(await listExports(c.var.deps, currentPrincipal(c), c.req.valid("query")), 200),
  );
  app.openapi(download, async (c) => {
    const file = await downloadExport(c.var.deps, currentPrincipal(c), c.req.valid("param").id);
    return c.body(file.body, 200, {
      "content-type": file.contentType,
      "content-disposition": `attachment; filename="${file.fileName}"`,
      "x-content-sha256": file.sha256,
      "cache-control": "no-store",
    });
  });
  app.openapi(verify, async (c) =>
    c.json(await verifyChain(c.var.deps, currentPrincipal(c), c.req.valid("query")), 200),
  );
}
