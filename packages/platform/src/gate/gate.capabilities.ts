import type { CapabilityEntry } from "../entries.ts";

export const CAPABILITIES = {
  "instance.ha": { tier: "enterprise", scope: "instance", owner: "07" },
  "products.environments": { tier: "enterprise", scope: "vendor", owner: "07", limitKey: "environments" },
  "licenses.floating": { tier: "enterprise", scope: "vendor", owner: "07", limitKey: "floating.licenses" },
  "activations.airgapped": { tier: "enterprise", scope: "vendor", owner: "07" },
  "trust.rotation": { tier: "enterprise", scope: "vendor", owner: "07" },
  "trust.kms": { tier: "enterprise", scope: "vendor", owner: "07", limitKey: "kms.keys" },
  "brands.multiple": { tier: "enterprise", scope: "vendor", owner: "07", limitKey: "brands" },
  "resellers.issuers": { tier: "enterprise", scope: "vendor", owner: "07", limitKey: "resellers" },
  "resellers.brands": { tier: "enterprise", scope: "vendor", owner: "07" },
  "resellers.reports": { tier: "enterprise", scope: "vendor", owner: "07" },
  "reports.advanced": { tier: "enterprise", scope: "vendor", owner: "07" },
  "events.siem": { tier: "enterprise", scope: "vendor", owner: "07" },
  "audit.advanced": { tier: "enterprise", scope: "vendor", owner: "07" },
  "auth.sso": { tier: "enterprise", scope: "vendor", owner: "07", limitKey: "sso.users" },
  "auth.productRoles": { tier: "enterprise", scope: "vendor", owner: "07" },
  "usage.metering": { tier: "enterprise", scope: "vendor", owner: "06" },
  "data.portability": { tier: "enterprise", scope: "vendor", owner: "05" },
  "billing.stripePanel": { tier: "cloud", scope: "instance", owner: "05" },
  "store.providers": { tier: "enterprise", scope: "vendor", owner: "08" },
  "distribution.artifacts": { tier: "enterprise", scope: "vendor", owner: "08", limitKey: "distribution.artifacts" },
} as const satisfies Record<string, CapabilityEntry>;
