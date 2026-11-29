export const useCaseSlugs = [
  "open-core",
  "self-hosted-and-on-prem",
  "desktop-cli-and-plugins",
  "ai-on-prem",
  "resellers",
  "sales-led",
] as const;

export type UseCaseSlug = (typeof useCaseSlugs)[number];

export const useCaseFeatures: Record<UseCaseSlug, readonly string[]> = {
  "open-core": ["dev.sdks", "dev.cli", "trials.core", "store.client", "whitelabel.brand"],
  "self-hosted-and-on-prem": [
    "activations.offline",
    "trust.simple",
    "activations.airgapped",
    "usage.reporting",
    "instance.install",
  ],
  "desktop-cli-and-plugins": ["activations.core", "licenses.limits", "dev.helpers", "licenses.terms", "store.client"],
  "ai-on-prem": ["licenses.limits", "usage.reporting", "activations.offline", "dev.sdks"],
  resellers: ["resellers.issuers", "resellers.brands", "resellers.reports", "trust.chain"],
  "sales-led": ["store.modes", "store.payment-links", "portal.client", "licenses.lifecycle"],
};
