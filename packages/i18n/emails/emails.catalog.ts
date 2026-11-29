export const EMAIL_COMMON_VARIABLES = ["brand.name", "brand.supportEmail", "brand.supportUrl"] as const;

export const EMAIL_KEY_VARIABLES = {
  license_key: ["customer.name", "product.name", "license.key", "portal.url"],
  order_ready: ["customer.name", "product.name", "order.total", "portal.url"],
  magic_link: ["link.url", "link.minutes"],
  trial_started: ["customer.name", "product.name", "trial.endsAt", "portal.url"],
  trial_ending: ["customer.name", "product.name", "trial.endsAt", "trial.daysLeft", "store.url"],
  trial_ended: ["customer.name", "product.name", "store.url"],
  subscription_ending: ["customer.name", "product.name", "subscription.endsAt", "portal.url"],
  renewal_upcoming: ["customer.name", "product.name", "license.endsAt", "portal.url"],
  payment_grace: ["customer.name", "product.name", "grace.endsAt", "portal.url"],
  limit_reached: ["customer.name", "product.name", "limit.name", "portal.url"],
  payment_link: ["customer.name", "product.name", "payment.url", "payment.expiresAt"],
  activation_link: ["customer.name", "product.name", "activation.url", "activation.expiresAt"],
  sales_contact_received: ["contact.name", "contact.email", "contact.message", "product.name"],
  takeover_notice: ["customer.name", "product.name", "instance.name", "portal.url"],
  usage_preview: [
    "customer.name",
    "product.name",
    "period.endsAt",
    "usage.amount",
    "usage.estimated",
    "usage.billedSeparately",
    "portal.url",
  ],
  usage_invoiced: ["customer.name", "product.name", "period.endsAt", "usage.amount", "portal.url"],
} as const;

export type EmailKey = keyof typeof EMAIL_KEY_VARIABLES;

export const EMAIL_KEYS = Object.keys(EMAIL_KEY_VARIABLES) as EmailKey[];

export function isEmailKey(key: string): key is EmailKey {
  return Object.hasOwn(EMAIL_KEY_VARIABLES, key);
}

export function variablesOf(key: EmailKey): readonly string[] {
  return [...EMAIL_COMMON_VARIABLES, ...EMAIL_KEY_VARIABLES[key]];
}

export interface EmailDefault {
  subject: string;
  body: string;
}

export type EmailDefaults = Record<EmailKey, EmailDefault>;
