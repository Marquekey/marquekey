import { z } from "@hono/zod-openapi";
import {
  PROVIDER_ENVIRONMENTS,
  PROVIDER_EVENT_RESULTS,
  PROVIDER_KINDS,
  PROVIDER_STATUSES,
} from "@marquekey/db/providers";
import { INTERVALS } from "@marquekey/db/store-settings";
import { defineMessage } from "@marquekey/i18n";
import { idSchema } from "../infra/http.ts";

const SECRET = z.string().trim().min(1).max(500);
const CODE = z.string().min(1).max(64);
const SUPPORT_LEVEL_KEY = z
  .string()
  .regex(/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/)
  .max(63);
const CHECKOUT_URL = z
  .string()
  .max(2000)
  .refine((value) => URL.canParse(value) && new URL(value).protocol === "https:", {
    message: defineMessage("an https URL").id,
  });

export const PaymentProvider = z
  .object({
    id: z.string(),
    mode: z.string(),
    kind: z.enum(PROVIDER_KINDS),
    accountLabel: z.string(),
    environment: z.enum(PROVIDER_ENVIRONMENTS),
    status: z.enum(PROVIDER_STATUSES),
    lastError: z.string().nullable(),
    hasWebhookEndpoint: z.boolean(),
    connectedAt: z.string(),
    lastSweptAt: z.string().nullable(),
    deletedAt: z.string().nullable(),
  })
  .openapi("PaymentProvider");

export const ProviderCreateInput = z
  .strictObject({
    kind: z.enum(PROVIDER_KINDS),
    apiKey: SECRET,
    webhookSecret: SECRET.optional(),
    accountLabel: z.string().trim().min(1).max(120).optional(),
  })
  .openapi("PaymentProviderInput", {
    example: { kind: "paddle", apiKey: "pdl_sdbx_apikey_example", accountLabel: "Acme on Paddle" },
  });

export const ProviderPatchInput = z
  .strictObject({
    accountLabel: z.string().trim().min(1).max(120).optional(),
    apiKey: SECRET.optional(),
    webhookSecret: SECRET.optional(),
  })
  .openapi("PaymentProviderPatch", { example: { accountLabel: "Acme on Paddle" } });

export const ProviderTest = z
  .object({ provider: PaymentProvider, isWorking: z.boolean() })
  .openapi("PaymentProviderTest");

export const ProviderDeleteQuery = z.object({
  force: z.enum(["true", "false"]).optional(),
  confirm: z.string().max(255).optional(),
});

export const ProviderCatalogItem = z
  .object({
    ref: z.string(),
    name: z.string(),
    interval: z.enum(INTERVALS).nullable(),
    amount: z.number().int().nullable(),
    currency: z.string().nullable(),
  })
  .openapi("ProviderCatalogItem");

const MappingAddons = z.strictObject({
  limit: z.record(CODE, z.number().int().min(1).max(Number.MAX_SAFE_INTEGER)).optional(),
});

export const ProviderMapping = z
  .object({
    id: z.string(),
    providerId: z.string(),
    productId: z.string(),
    externalRef: z.string(),
    planId: z.string(),
    instances: z.number().int(),
    addons: z.object({ limit: z.record(z.string(), z.number().int()).optional() }),
    supportLevelKey: z.string().nullable(),
    interval: z.enum(INTERVALS).nullable(),
    perpetual: z.boolean(),
    checkoutUrl: z.string().nullable(),
    enabled: z.boolean(),
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .openapi("ProviderMapping");

export const MappingCreateInput = z
  .strictObject({
    productId: idSchema(),
    externalRef: z.string().trim().min(1).max(200),
    planId: idSchema(),
    instances: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER).optional(),
    addons: MappingAddons.optional(),
    supportLevelKey: SUPPORT_LEVEL_KEY.nullable().optional(),
    interval: z.enum(INTERVALS).nullable().optional(),
    perpetual: z.boolean().optional(),
    checkoutUrl: CHECKOUT_URL.nullable().optional(),
    enabled: z.boolean().optional(),
  })
  .openapi("ProviderMappingInput", {
    example: {
      productId: "prod_01J0000000000000000000000",
      externalRef: "pri_01h0example",
      planId: "plan_01J0000000000000000000000",
      instances: 1,
      interval: "P1Y",
    },
  });

export const MappingPatchInput = z
  .strictObject({
    planId: idSchema().optional(),
    instances: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER).optional(),
    addons: MappingAddons.optional(),
    supportLevelKey: SUPPORT_LEVEL_KEY.nullable().optional(),
    interval: z.enum(INTERVALS).nullable().optional(),
    perpetual: z.boolean().optional(),
    checkoutUrl: CHECKOUT_URL.nullable().optional(),
    enabled: z.boolean().optional(),
  })
  .openapi("ProviderMappingPatch", { example: { enabled: false } });

export const MappingParams = z.object({ id: idSchema(), mappingId: idSchema() });

export const MappingListQuery = z.object({
  productId: idSchema().optional(),
});

export const ProviderEvent = z
  .object({
    id: z.string(),
    providerId: z.string(),
    eventId: z.string(),
    type: z.string(),
    receivedAt: z.string(),
    result: z.enum(PROVIDER_EVENT_RESULTS),
    objectRef: z.string().nullable(),
    purchaseRef: z.string().nullable(),
    amount: z.number().int().nullable(),
    currency: z.string().nullable(),
  })
  .openapi("ProviderEvent");

export const EventParams = z.object({ id: idSchema(), eventId: idSchema() });

export const ProviderSync = z
  .object({ provider: PaymentProvider, read: z.number().int(), failed: z.number().int() })
  .openapi("PaymentProviderSync");

export const ProviderEventReceived = z.object({ received: z.literal(true) }).openapi("ProviderEventReceived");

export const EventListQuery = z.object({
  result: z.enum(PROVIDER_EVENT_RESULTS).optional(),
});
