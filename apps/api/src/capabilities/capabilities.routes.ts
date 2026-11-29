import { z } from "@hono/zod-openapi";
import { INSTANCE_LICENSE_STATES } from "@marquekey/db/instance";
import { CAPABILITIES } from "@marquekey/platform/capabilities";
import { CAPABILITY_LIMIT_KEYS } from "@marquekey/platform/entries";
import { requireSession } from "../infra/authz.ts";
import type { App } from "../infra/context.ts";
import { type Capability, defineRoute, json, problemResponses } from "../infra/http.ts";
import { listCapabilities } from "./capabilities.service.ts";

const CapabilityStatuses = z
  .object({
    state: z.enum(INSTANCE_LICENSE_STATES),
    upgradeUrl: z.string(),
    notice: z.object({ kind: z.enum(["expiring", "grace"]), endsAt: z.string() }).nullable(),
    items: z.array(
      z
        .object({
          capability: z.enum(Object.keys(CAPABILITIES) as [Capability, ...Capability[]]),
          tier: z.enum(["enterprise", "cloud"]),
          scope: z.enum(["instance", "vendor"]),
          status: z.enum(["enabled", "locked"]),
          limitKey: z.enum(CAPABILITY_LIMIT_KEYS).nullable(),
          limit: z.number().int().nonnegative().nullable(),
        })
        .openapi("CapabilityStatus"),
    ),
  })
  .openapi("CapabilityStatuses");

const list = defineRoute({
  method: "get",
  path: "/v1/capabilities",
  operationId: "capabilities.list",
  policy: requireSession,
  responses: { 200: json(CapabilityStatuses), ...problemResponses },
});

export function registerRoutes(app: App) {
  app.openapi(list, async (c) =>
    c.json(await listCapabilities(c.var.deps, c.var.session?.vendorId ?? null, c.var.session), 200),
  );
}
