import type { EmailDefaults } from "./emails.catalog.ts";

export const EMAILS_EN: EmailDefaults = {
  license_key: {
    subject: "Your {{product.name}} license key",
    body: "Hi {{customer.name}},\n\nHere is the license key for {{product.name}}:\n\n**{{license.key}}**\n\nKeep it safe. It is shown only in this email and it activates the product on your servers.\n\nActivate it from your portal: [{{portal.url}}]({{portal.url}})",
  },
  order_ready: {
    subject: "Your {{product.name}} order is ready",
    body: "Hi {{customer.name}},\n\nThanks for your purchase of {{product.name}} ({{order.total}}). Your license is ready.\n\nSee it in your portal: [{{portal.url}}]({{portal.url}})",
  },
  magic_link: {
    subject: "Your sign-in link",
    body: "Use this link to sign in. It works once and expires in {{link.minutes}} minutes.\n\n[Sign in]({{link.url}})",
  },
  trial_started: {
    subject: "Your {{product.name}} trial has started",
    body: "Hi {{customer.name}},\n\nYour trial of {{product.name}} runs until {{trial.endsAt}}.\n\nManage it in your portal: [{{portal.url}}]({{portal.url}})",
  },
  trial_ending: {
    subject: "Your {{product.name}} trial ends on {{trial.endsAt}}",
    body: "Hi {{customer.name}},\n\nYour trial of {{product.name}} ends on {{trial.endsAt}}. To keep using it, pick one of the options below.",
  },
  trial_ended: {
    subject: "Your {{product.name}} trial has ended",
    body: "Hi {{customer.name}},\n\nYour trial of {{product.name}} has ended. Nothing was deleted. You can continue with one of the options below.",
  },
  subscription_ending: {
    subject: "Your {{product.name}} subscription is ending",
    body: "Hi {{customer.name}},\n\nYour subscription to {{product.name}} ends on {{subscription.endsAt}}.\n\nTo keep your license, renew it in your portal: [{{portal.url}}]({{portal.url}})",
  },
  renewal_upcoming: {
    subject: "Your {{product.name}} license expires soon",
    body: "Hi {{customer.name}},\n\nYour license for {{product.name}} expires on {{license.endsAt}}.\n\nContact us to renew it, or review it in your portal: [{{portal.url}}]({{portal.url}})",
  },
  payment_grace: {
    subject: "Action needed: {{product.name}} payment",
    body: "Hi {{customer.name}},\n\nYour contract for {{product.name}} has ended without a payment. Your license keeps working until {{grace.endsAt}}.\n\nReview it in your portal: [{{portal.url}}]({{portal.url}})",
  },
  limit_reached: {
    subject: "{{product.name}} reached a limit",
    body: "Hi {{customer.name}},\n\nYour license for {{product.name}} reached its limit: {{limit.name}}.\n\nSee your usage in your portal: [{{portal.url}}]({{portal.url}})",
  },
  payment_link: {
    subject: "Your payment link for {{product.name}}",
    body: "Hi {{customer.name}},\n\nUse this link to pay for {{product.name}}. It expires on {{payment.expiresAt}}.\n\n[Pay now]({{payment.url}})",
  },
  activation_link: {
    subject: "Activate {{product.name}}",
    body: "Hi {{customer.name}},\n\nUse this link to activate {{product.name}}. It works once and expires on {{activation.expiresAt}}.\n\n[Activate]({{activation.url}})",
  },
  sales_contact_received: {
    subject: "New sales request for {{product.name}}",
    body: "{{contact.name}} ({{contact.email}}) wrote about {{product.name}}:\n\n{{contact.message}}",
  },
  takeover_notice: {
    subject: "Your {{product.name}} license moved to another server",
    body: "Hi {{customer.name}},\n\nYour license for {{product.name}} is now active on {{instance.name}}.\n\nIf this was not you, review it in your portal: [{{portal.url}}]({{portal.url}})",
  },
  usage_preview: {
    subject: "Your {{product.name}} usage preview",
    body: "Hi {{customer.name}},\n\nThe usage charge so far for {{product.name}} is {{usage.amount}} ({{usage.estimated}}). The period ends on {{period.endsAt}}. {{usage.billedSeparately}}\n\nSee the detail in your portal: [{{portal.url}}]({{portal.url}})",
  },
  usage_invoiced: {
    subject: "Your {{product.name}} usage was invoiced",
    body: "Hi {{customer.name}},\n\nThe usage above your plan for {{product.name}} was invoiced: {{usage.amount}}. The period ended on {{period.endsAt}}.\n\nSee the detail in your portal: [{{portal.url}}]({{portal.url}})",
  },
};
