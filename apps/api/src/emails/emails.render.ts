import { defineMessage, type Locale } from "@marquekey/i18n";
import { type EmailKey, variablesOf } from "@marquekey/i18n/emails";
import { poweredByLink } from "../cloud-plans/cloud-plans.service.ts";
import { AppError } from "../infra/errors.ts";
import { translate } from "../infra/i18n.ts";
import { escapeHtml, markdownToHtml, markdownToText, plainSubject, variablesIn } from "./emails.markdown.ts";

const SUPPORT = defineMessage("Support");
const TERMS = defineMessage("Terms");
const PRIVACY = defineMessage("Privacy");
const UNKNOWN_VARIABLE = defineMessage("the variable {variable} is not available in this email");

export interface EmailBrand {
  name: string;
  legalName: string | null;
  supportEmail: string | null;
  supportUrl: string | null;
  termsUrl: string | null;
  privacyUrl: string | null;
  hasLogo: boolean;
  poweredBy: boolean;
  radius: number;
  colors: {
    background: string;
    card: string;
    text: string;
    muted: string;
    border: string;
    link: string;
    button: string;
    buttonText: string;
  };
}

export const NEUTRAL_COLORS: EmailBrand["colors"] = {
  background: "#f5f5f5",
  card: "#ffffff",
  text: "#0a0a0a",
  muted: "#636363",
  border: "#e5e5e5",
  link: "#0a0a0a",
  button: "#0a0a0a",
  buttonText: "#ffffff",
};

export function assertKnownVariables(key: EmailKey, ...texts: string[]) {
  const allowed = new Set(variablesOf(key));
  for (const text of texts) {
    for (const variable of variablesIn(text)) {
      if (!allowed.has(variable)) {
        throw new AppError("template_variable_unknown", UNKNOWN_VARIABLE, { variable }, { variable });
      }
    }
  }
}

export function brandValues(brand: EmailBrand | null): Record<string, string> {
  return {
    "brand.name": brand?.name ?? "",
    "brand.supportEmail": brand?.supportEmail ?? "",
    "brand.supportUrl": brand?.supportUrl ?? "",
  };
}

export interface RenderInput {
  locale: Locale;
  subject: string;
  bodyMd: string;
  values: Readonly<Record<string, string>>;
  brand: EmailBrand | null;
  origin: string | null;
  isTest: boolean;
  actions?: readonly EmailAction[];
}

export interface EmailAction {
  label: string;
  url: string;
}

function actionsHtml(actions: readonly EmailAction[], brand: EmailBrand | null): string {
  const colors = brand?.colors ?? NEUTRAL_COLORS;
  const radius = brand?.radius ?? 8;
  const buttons = actions.map(
    (action) =>
      `<a href="${escapeHtml(action.url)}" style="display:inline-block;margin:0 8px 8px 0;background:${escapeHtml(colors.button)};color:${escapeHtml(colors.buttonText)};padding:10px 16px;border-radius:${radius}px;text-decoration:none">${escapeHtml(action.label)}</a>`,
  );
  return buttons.length === 0 ? "" : `<p style="margin:24px 0 0">${buttons.join("")}</p>`;
}

export interface RenderedEmail {
  subject: string;
  html: string;
  text: string;
}

function footerLinks(brand: EmailBrand, locale: Locale) {
  const support = brand.supportUrl ?? (brand.supportEmail ? `mailto:${brand.supportEmail}` : null);
  return [
    support ? { label: translate(locale, SUPPORT), url: support } : null,
    brand.termsUrl ? { label: translate(locale, TERMS), url: brand.termsUrl } : null,
    brand.privacyUrl ? { label: translate(locale, PRIVACY), url: brand.privacyUrl } : null,
    brand.poweredBy ? poweredByLink(locale) : null,
  ].filter((link) => link !== null);
}

function headerOf(brand: EmailBrand | null, origin: string | null, name: string): string {
  if (brand?.hasLogo && origin) {
    return `<img src="${escapeHtml(`${origin}/brand/assets/logo-light`)}" alt="${name}" height="40" style="display:block;height:40px;margin:0 0 24px">`;
  }
  return name ? `<p style="margin:0 0 24px;font-size:20px;font-weight:600">${name}</p>` : "";
}

export function layoutHtml(input: Pick<RenderInput, "brand" | "origin" | "locale">, bodyHtml: string): string {
  const { brand, origin, locale } = input;
  const colors = brand?.colors ?? NEUTRAL_COLORS;
  const radius = brand?.radius ?? 8;
  const name = escapeHtml(brand?.name ?? "");
  const logo = headerOf(brand, origin, name);
  const links = brand ? footerLinks(brand, locale) : [];
  const footerParts = [
    ...(brand?.legalName ? [`&copy; ${escapeHtml(brand.legalName)}`] : []),
    ...links.map(
      (link) =>
        `<a href="${escapeHtml(link.url)}" style="color:${escapeHtml(colors.muted)}">${escapeHtml(link.label)}</a>`,
    ),
  ];
  const footer =
    footerParts.length > 0
      ? `<p style="margin:16px 0 0;font-size:12px;color:${escapeHtml(colors.muted)}">${footerParts.join(" &middot; ")}</p>`
      : "";
  return `<!doctype html><html lang="${locale}"><body style="margin:0;padding:24px 12px;background:${escapeHtml(colors.background)}"><div style="max-width:560px;margin:0 auto"><div style="background:${escapeHtml(colors.card)};border:1px solid ${escapeHtml(colors.border)};border-radius:${radius}px;padding:32px;font-family:-apple-system,Helvetica,Arial,sans-serif;font-size:15px;line-height:1.6;color:${escapeHtml(colors.text)}">${logo}${bodyHtml}</div>${footer}</div></body></html>`;
}

export function layoutText(input: Pick<RenderInput, "brand" | "locale">, bodyText: string): string {
  const { brand, locale } = input;
  const links = brand ? footerLinks(brand, locale) : [];
  return [
    bodyText,
    ...(brand?.legalName ? ["", `(c) ${brand.legalName}`] : []),
    ...links.map((link) => `${link.label}: ${link.url}`),
  ].join("\n");
}

export function renderEmail(input: RenderInput): RenderedEmail {
  const values = { ...brandValues(input.brand), ...input.values };
  const subject = plainSubject(input.subject, values);
  const linkColor = (input.brand?.colors ?? NEUTRAL_COLORS).link;
  const actions = input.actions ?? [];
  const actionLines = actions.map((action) => `${action.label}: ${action.url}`);
  return {
    subject: input.isTest ? `[Test] ${subject}` : subject,
    html: layoutHtml(input, markdownToHtml(input.bodyMd, values, linkColor) + actionsHtml(actions, input.brand)),
    text: layoutText(input, [markdownToText(input.bodyMd, values), ...actionLines].join("\n\n")),
  };
}

export const SAMPLE_VALUES: Readonly<Record<string, string>> = {
  "customer.name": "Alex Customer",
  "product.name": "Acme Server",
  "license.key": "mk_test_SAMPLE-KEY-0000-0000",
  "license.endsAt": "2027-01-31",
  "portal.url": "https://portal.example.com",
  "store.url": "https://store.example.com",
  "order.total": "USD 120.00",
  "link.url": "https://store.example.com/sign-in#token=sample",
  "link.minutes": "15",
  "trial.endsAt": "2027-01-15",
  "trial.daysLeft": "3",
  "subscription.endsAt": "2027-02-01",
  "grace.endsAt": "2027-02-15",
  "limit.name": "Instances",
  "payment.url": "https://pay.example.com/sample",
  "payment.expiresAt": "2027-02-01",
  "activation.url": "https://portal.example.com/a/ABCD-EFGH",
  "activation.expiresAt": "2027-01-10 12:15",
  "contact.name": "Sam Prospect",
  "contact.email": "sam@example.com",
  "contact.message": "We would like a quote for 20 seats.",
  "instance.name": "server-02",
  "period.endsAt": "2027-01-31",
  "usage.amount": "USD 48.00",
};

export function sampleValuesOf(key: EmailKey, brand: EmailBrand | null): Record<string, string> {
  const values = brandValues(brand);
  for (const name of variablesOf(key)) {
    values[name] ??= SAMPLE_VALUES[name] ?? "";
  }
  return values;
}
