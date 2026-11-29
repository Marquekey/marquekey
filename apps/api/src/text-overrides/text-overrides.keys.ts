export const SITE_TEXT_KEYS = [
  "store.headline",
  "store.subtitle",
  "store.footer",
  "store.closed",
  "portal.headline",
  "portal.footer",
  "portal.closed",
] as const;

export const SDK_TEXT_KEYS = [
  "sdk.expired",
  "sdk.grace",
  "sdk.featureNotLicensed",
  "sdk.instanceLimitReached",
  "sdk.unlicensed",
] as const;

export const TEXT_KEYS = [...SITE_TEXT_KEYS, ...SDK_TEXT_KEYS] as const;

export type TextKey = (typeof TEXT_KEYS)[number];
