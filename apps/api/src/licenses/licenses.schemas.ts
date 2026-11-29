import { z } from "@hono/zod-openapi";
import { LICENSE_STATUSES, LICENSE_SUSPENSION_REASONS } from "@marquekey/contracts/enums";
import { LICENSE_TERMS } from "@marquekey/db/plans";

const Overrides = z
  .object({
    featuresAdd: z.array(z.string()),
    featuresRemove: z.array(z.string()),
    limits: z.record(z.string(), z.number()),
    maxActivations: z.number().int().nullable(),
    documentSeconds: z.number().int().nullable(),
    graceSeconds: z.number().int().nullable(),
  })
  .openapi("LicenseOverrides");

export const License = z
  .object({
    id: z.string(),
    productId: z.string(),
    customerId: z.string(),
    resellerId: z.string().nullable(),
    planId: z.string(),
    status: z.enum(LICENSE_STATUSES),
    suspensionReason: z.enum(LICENSE_SUSPENSION_REASONS).nullable(),
    term: z.enum(LICENSE_TERMS),
    contractEndsAt: z.string().nullable(),
    paidThroughAt: z.string().nullable(),
    scheduledMaxActivations: z.number().int().nullable(),
    revision: z.number().int(),
    overLimit: z.array(z.object({ limit: z.string(), used: z.number(), max: z.number() })).nullable(),
    overLimitSince: z.string().nullable(),
    metadata: z.record(z.string(), z.unknown()).nullable(),
    keyPrefix: z.string().nullable(),
    overrides: Overrides,
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .openapi("License");
