import { z } from "zod";
import { PLANS } from "../contact-sales/contact-sales.fields.ts";

const contactPlan = z.enum(PLANS);

const selfHostedPlan = z.object({
  key: z.enum(["community", "team", "business", "custom"]),
  free: z.boolean(),
  contactPlan: contactPlan.nullable(),
  support: z.enum(["community", "email-72h", "email-24h", "direct"]),
  features: z.array(z.string()),
});

const cloudPlan = z.object({
  key: z.enum(["dev", "starter", "growth", "scale", "enterprise"]),
  free: z.boolean(),
  contactPlan: contactPlan.nullable(),
  activeLicenses: z.number().int().positive().nullable(),
  products: z.number().int().positive().nullable(),
  users: z.number().int().positive().nullable(),
  customDomains: z.number().int().nonnegative().nullable(),
  poweredBy: z.boolean(),
  support: z.enum(["community", "email-72h", "email-24h", "contract"]),
  sla: z.boolean(),
  enterpriseIncluded: z.boolean(),
});

const pricingSchema = z.object({
  selfHosted: z.array(selfHostedPlan),
  cloud: z.array(cloudPlan),
});

export type SelfHostedPlan = z.infer<typeof selfHostedPlan>;
export type CloudPlan = z.infer<typeof cloudPlan>;
export type PricingData = z.infer<typeof pricingSchema>;

export const pricing: PricingData = pricingSchema.parse({
  selfHosted: [
    { key: "community", free: true, contactPlan: null, support: "community", features: [] },
    {
      key: "team",
      free: false,
      contactPlan: "team",
      support: "email-72h",
      features: [
        "products.environments",
        "audit.advanced",
        "reports.advanced",
        "licenses.floating",
        "store.providers",
        "brands.multiple",
        "data.portability",
        "distribution.artifacts",
      ],
    },
    {
      key: "business",
      free: false,
      contactPlan: "business",
      support: "email-24h",
      features: [
        "resellers.issuers",
        "resellers.brands",
        "resellers.reports",
        "auth.sso",
        "auth.productRoles",
        "usage.metering",
        "events.siem",
        "trust.rotation",
      ],
    },
    {
      key: "custom",
      free: false,
      contactPlan: "custom",
      support: "direct",
      features: ["instance.ha", "trust.kms", "activations.airgapped"],
    },
  ],
  cloud: [
    {
      key: "dev",
      free: true,
      contactPlan: null,
      activeLicenses: 100,
      products: 1,
      users: 1,
      customDomains: 0,
      poweredBy: true,
      support: "community",
      sla: false,
      enterpriseIncluded: false,
    },
    {
      key: "starter",
      free: false,
      contactPlan: "cloud-starter",
      activeLicenses: 500,
      products: 10,
      users: 5,
      customDomains: 2,
      poweredBy: false,
      support: "email-72h",
      sla: false,
      enterpriseIncluded: false,
    },
    {
      key: "growth",
      free: false,
      contactPlan: "cloud-growth",
      activeLicenses: 2500,
      products: 25,
      users: 15,
      customDomains: 10,
      poweredBy: false,
      support: "email-24h",
      sla: true,
      enterpriseIncluded: false,
    },
    {
      key: "scale",
      free: false,
      contactPlan: "cloud-scale",
      activeLicenses: 10000,
      products: 100,
      users: 50,
      customDomains: 50,
      poweredBy: false,
      support: "email-24h",
      sla: true,
      enterpriseIncluded: true,
    },
    {
      key: "enterprise",
      free: false,
      contactPlan: "cloud-enterprise",
      activeLicenses: null,
      products: null,
      users: null,
      customDomains: null,
      poweredBy: false,
      support: "contract",
      sla: true,
      enterpriseIncluded: true,
    },
  ],
});

export type SelfHostedKey = SelfHostedPlan["key"];

const ORDER: readonly SelfHostedKey[] = ["community", "team", "business", "custom"];

export function planCapabilities(key: SelfHostedKey, data: PricingData = pricing): string[] {
  const upTo = ORDER.indexOf(key);
  return data.selfHosted.filter((plan) => ORDER.indexOf(plan.key) <= upTo).flatMap((plan) => plan.features);
}

export function comparedCapabilities(data: PricingData = pricing): string[] {
  return planCapabilities("custom", data);
}

const INSTANCE_OPERATED = new Set(["instance.ha", "trust.kms"]);
const EVERY_CLOUD_PLAN = new Set(["usage.metering", "data.portability"]);

export function cloudCoverage(capability: string): "all" | "scale" | "managed" {
  if (INSTANCE_OPERATED.has(capability)) {
    return "managed";
  }
  return EVERY_CLOUD_PLAN.has(capability) ? "all" : "scale";
}
