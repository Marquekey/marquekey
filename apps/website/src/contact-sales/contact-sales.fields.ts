export const TEAM_SIZES = ["1-10", "11-50", "51-200", "201-500", "501-1000", "1000+"] as const;

export const INTERESTS = ["self-hosted-enterprise", "cloud"] as const;

export const PLANS = [
  "team",
  "business",
  "cloud-starter",
  "cloud-growth",
  "cloud-scale",
  "custom",
  "cloud-enterprise",
  "not-sure",
] as const;

export const PLAN_INTEREST: Record<Plan, Interest | null> = {
  team: "self-hosted-enterprise",
  business: "self-hosted-enterprise",
  "cloud-starter": "cloud",
  "cloud-growth": "cloud",
  "cloud-scale": "cloud",
  custom: "self-hosted-enterprise",
  "cloud-enterprise": "cloud",
  "not-sure": null,
};

export const SCALE = {
  label: "Products to license",
  options: ["1", "2-5", "6-20", "20+"],
} as const;

export const FIELD_LIMITS = {
  firstName: 120,
  lastName: 120,
  email: 255,
  company: 255,
  message: 5000,
  sourcePath: 255,
  sourceAction: 64,
} as const;

export const SOURCE_ACTION_PATTERN = /^[a-z0-9-]+$/;

export const FREE_EMAIL_DOMAINS: ReadonlySet<string> = new Set([
  "gmail.com",
  "googlemail.com",
  "yahoo.com",
  "ymail.com",
  "hotmail.com",
  "outlook.com",
  "live.com",
  "msn.com",
  "icloud.com",
  "me.com",
  "mac.com",
  "aol.com",
  "proton.me",
  "protonmail.com",
  "gmx.com",
  "gmx.net",
  "mail.com",
  "yandex.com",
  "yandex.ru",
  "zoho.com",
  "tutanota.com",
  "hey.com",
  "qq.com",
  "163.com",
]);

export type Interest = (typeof INTERESTS)[number];
export type Plan = (typeof PLANS)[number];
export type Scale = (typeof SCALE.options)[number];

export function isWorkEmail(email: string): boolean {
  const domain = email.slice(email.lastIndexOf("@") + 1).toLowerCase();
  return !FREE_EMAIL_DOMAINS.has(domain);
}

export function isInterest(value: string): value is Interest {
  return INTERESTS.some((interest) => interest === value);
}

export function isPlan(value: string): value is Plan {
  return PLANS.some((plan) => plan === value);
}
