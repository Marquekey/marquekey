import type { ValueOf } from "../infra/settings.ts";

const PROFILE_NAMES = ["selfhosted", "cloud"] as const;

export type ProfileName = (typeof PROFILE_NAMES)[number];

const PROFILE_KEYS = [
  "instance.profile",
  "signup.enabled",
  "signup.blockedEmailDomains",
  "cloud.plans.enforced",
  "webhooks.allowPrivateTargets",
  "cloud.vendorHostDomain",
] as const;

export type ProfileKey = (typeof PROFILE_KEYS)[number];

export type ProfileSettings = { [K in ProfileKey]: ValueOf<K> };

const DISPOSABLE_EMAIL_DOMAINS: readonly string[] = [
  "10minutemail.com",
  "guerrillamail.com",
  "mailinator.com",
  "tempmail.com",
  "throwawaymail.com",
  "trashmail.com",
  "yopmail.com",
];

export const PROFILES: Record<ProfileName, Readonly<ProfileSettings>> = {
  selfhosted: {
    "instance.profile": "selfhosted",
    "signup.enabled": false,
    "signup.blockedEmailDomains": [],
    "cloud.plans.enforced": false,
    "webhooks.allowPrivateTargets": false,
    "cloud.vendorHostDomain": null,
  },
  cloud: {
    "instance.profile": "cloud",
    "signup.enabled": true,
    "signup.blockedEmailDomains": [...DISPOSABLE_EMAIL_DOMAINS],
    "cloud.plans.enforced": true,
    "webhooks.allowPrivateTargets": false,
    "cloud.vendorHostDomain": "marquekey.io",
  },
};

export const PROFILE_KEY_LIST: readonly ProfileKey[] = PROFILE_KEYS;
