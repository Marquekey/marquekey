import { z } from "@hono/zod-openapi";
import { LICENSE_STATUSES } from "@marquekey/contracts/enums";
import { BULK_MAX_LICENSES_CEILING } from "@marquekey/platform/licenses/licenses.settings";
import { idSchema } from "../infra/http.ts";

const CODE = z.string().min(1).max(64);

const BulkSelection = z
  .strictObject({
    productId: idSchema(),
    licenseIds: z.array(idSchema()).min(1).max(BULK_MAX_LICENSES_CEILING).optional(),
    customerIds: z.array(idSchema()).min(1).max(BULK_MAX_LICENSES_CEILING).optional(),
    planId: idSchema().optional(),
    status: z.enum(LICENSE_STATUSES).optional(),
  })
  .openapi("LicenseBulkSelection");

const BulkAction = z
  .discriminatedUnion("type", [
    z.strictObject({ type: z.literal("addFeatures"), features: z.array(CODE).min(1).max(256) }),
    z.strictObject({ type: z.literal("removeFeatures"), features: z.array(CODE).min(1).max(256) }),
    z.strictObject({
      type: z.literal("setLimits"),
      limits: z
        .record(CODE, z.number().int().min(0).max(Number.MAX_SAFE_INTEGER))
        .refine((limits) => Object.keys(limits).length > 0),
    }),
    z.strictObject({ type: z.literal("removeLimits"), limits: z.array(CODE).min(1).max(256) }),
    z.strictObject({ type: z.literal("changePlan"), planId: idSchema() }),
    z.strictObject({ type: z.literal("suspend") }),
    z.strictObject({ type: z.literal("resume") }),
  ])
  .openapi("LicenseBulkAction");

export type BulkSelectionInput = z.infer<typeof BulkSelection>;
export type BulkActionInput = z.infer<typeof BulkAction>;

export const BulkPreviewInput = z
  .strictObject({ selection: BulkSelection, action: BulkAction })
  .openapi("LicenseBulkPreviewInput", {
    example: {
      selection: { productId: "prod_01J...", planId: "plan_01J..." },
      action: { type: "addFeatures", features: ["reports"] },
    },
  });

export const BulkApplyInput = z
  .strictObject({ previewToken: idSchema() })
  .openapi("LicenseBulkApplyInput", { example: { previewToken: "bulk_01J..." } });

const Failure = z.object({ licenseId: z.string(), code: z.string(), message: z.string() });

export const BulkPreview = z
  .object({
    previewToken: z.string(),
    expiresAt: z.string(),
    total: z.number().int(),
    missing: z.number().int(),
    willChange: z.number().int(),
    unchanged: z.number().int(),
    failures: z.array(Failure),
  })
  .openapi("LicenseBulkPreviewOneTimeSecret");

export const BulkOperation = z
  .object({
    id: z.string(),
    productId: z.string(),
    status: z.enum(["previewed", "pending", "running", "completed"]),
    selection: z.record(z.string(), z.unknown()),
    action: z.record(z.string(), z.unknown()),
    total: z.number().int(),
    processed: z.number().int(),
    changed: z.number().int(),
    unchanged: z.number().int(),
    failed: z.number().int(),
    failures: z.array(Failure),
    expiresAt: z.string(),
    createdAt: z.string(),
    startedAt: z.string().nullable(),
    completedAt: z.string().nullable(),
  })
  .openapi("LicenseBulkOperation");
