import { POOL_EXHAUSTED } from "../floating.ts";
import { sdkMessage } from "../messages/index.ts";
import { fillPlaceholders as fill, matchLocale as screenLocale } from "../messages/text.ts";
import type { CatalogTypes, License, LicenseState, OfflineRequestKind } from "../types.ts";
import { type Labels, labelsOf, type ScreenLocale } from "./labels.ts";

export interface ScreenBrand {
  name?: string;
  logoUrl?: string;
  accent?: string;
}

export interface ScreenLinks {
  portalUrl?: string;
  storeUrl?: string;
  supportUrl?: string;
}

export interface ScreenOptions {
  brand?: ScreenBrand;
  links?: ScreenLinks;
  locale?: string;
}

export interface Notice {
  tone: "ok" | "bad";
  text: string;
}

export interface Palette {
  accent: string;
  background: string | null;
  foreground: string | null;
}

export interface Screen {
  locale: ScreenLocale;
  labels: Labels;
  name: string;
  logoLight: string | null;
  logoDark: string | null;
  light: Palette;
  dark: Palette;
  state: LicenseState;
  message: string;
  rows: readonly (readonly [string, string])[];
  features: readonly string[];
  limits: readonly (readonly [string, string])[];
  portalUrl: string | null;
  upgradeUrl: string | null;
  supportUrl: string | null;
  kinds: readonly OfflineRequestKind[];
  notice: Notice | null;
}

const HEX = /^#[0-9a-fA-F]{6}$/;
const WEB_URL = /^(https?:\/\/|\/(?![/\\]))/i;
const DEFAULT_ACCENT = "#2b5fd9";
const TEXT_KEYS: Readonly<Record<string, string>> = {
  grace: "sdk.grace",
  expired: "sdk.expired",
  unlicensed: "sdk.unlicensed",
};

function webUrl(url: string | null | undefined): string | null {
  return typeof url === "string" && WEB_URL.test(url) ? url : null;
}

function hex(color: string | undefined): string | null {
  return color !== undefined && HEX.test(color) ? color : null;
}

export function pickLocale(
  options: ScreenOptions,
  preferred: ScreenLocale | null,
  branded: string | undefined,
): ScreenLocale {
  return screenLocale(options.locale) ?? preferred ?? screenLocale(branded) ?? "en";
}

function day(locale: ScreenLocale, iso: string): string {
  return new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeZone: "UTC" }).format(new Date(iso));
}

export function tidy(text: string): string {
  return text.replace(/\s+(?:at|en|em)\s*\./gi, ".").replace(/ {2,}/g, " ");
}

function messageOf<C extends CatalogTypes>(
  license: License<C>,
  labels: Labels,
  locale: ScreenLocale,
  params: Record<string, string>,
): string {
  const { branding, state, serverStatus } = license;
  const key = TEXT_KEYS[state];
  const override = key === undefined ? undefined : branding?.texts[key as keyof typeof branding.texts];
  if (serverStatus !== null && serverStatus !== "active") {
    const refusal = sdkMessage(`server_status.${serverStatus}`, locale, params);
    if (refusal !== undefined) {
      return tidy(refusal);
    }
  }
  if (license.serverReason === POOL_EXHAUSTED && (state === "expired" || state === "unlicensed")) {
    return tidy(fill(labels.floating.poolExhausted, params));
  }
  if (override?.trim()) {
    return tidy(fill(override, params));
  }
  return tidy(fill(leaseEndedOf(license) ? labels.floating.expired : labels.messages[state], params));
}

function leaseEndedOf<C extends CatalogTypes>(license: License<C>): boolean {
  const { state, details } = license;
  return state === "expired" && details !== null && details.graceUntil === details.expiresAt;
}

function rowsOf<C extends CatalogTypes>(license: License<C>, labels: Labels, locale: ScreenLocale): [string, string][] {
  const { details, state } = license;
  const rows: [string, string][] = [];
  if (details !== null) {
    rows.push([labels.plan, details.plan]);
    if (details.customer !== null) {
      rows.push([labels.customer, details.customer.name]);
    }
    rows.push([labels.validUntil, day(locale, details.expiresAt)]);
    if (state === "grace") {
      rows.push([labels.graceUntil, day(locale, details.graceUntil)]);
    }
  }
  rows.push([labels.instance, license.instance.id]);
  return rows;
}

export function screenOf<C extends CatalogTypes>(
  license: License<C>,
  options: ScreenOptions,
  preferred: ScreenLocale | null,
  notice: Notice | null,
): Screen {
  const { branding, details, state } = license;
  const locale = pickLocale(options, preferred, branding?.locale);
  const labels = labelsOf(locale);
  const name = options.brand?.name ?? branding?.name ?? "";
  const configured = hex(options.brand?.accent);
  const logoConfigured = webUrl(options.brand?.logoUrl);
  const portalUrl = webUrl(options.links?.portalUrl ?? branding?.links.portalUrl);
  const storeUrl = webUrl(options.links?.storeUrl ?? branding?.links.storeUrl);
  const supportUrl = webUrl(options.links?.supportUrl ?? branding?.links.supportUrl);
  const upgradeUrl = webUrl(license.upgradeUrl()) ?? storeUrl;
  const palette = (mode: "light" | "dark"): Palette => ({
    accent: configured ?? hex(branding?.colors[mode].accent) ?? DEFAULT_ACCENT,
    background: hex(branding?.colors[mode].background),
    foreground: hex(branding?.colors[mode].foreground),
  });
  const params: Record<string, string> = {
    vendorName: name,
    date: details === null ? "" : day(locale, details.expiresAt),
    graceUntil: details === null ? "" : day(locale, details.graceUntil),
    renewUrl: upgradeUrl ?? "",
    upgradeUrl: upgradeUrl ?? "",
    storeUrl: storeUrl ?? "",
    portalUrl: portalUrl ?? "",
    supportUrl: supportUrl ?? portalUrl ?? "",
  };
  const message = messageOf(license, labels, locale, params);
  const rows = rowsOf(license, labels, locale);
  const usable = state === "valid" || state === "grace" || state === "paused";
  return {
    locale,
    labels,
    name,
    logoLight: logoConfigured ?? webUrl(branding?.logos.light),
    logoDark: logoConfigured ?? webUrl(branding?.logos.dark),
    light: palette("light"),
    dark: palette("dark"),
    state,
    message,
    rows,
    features:
      usable && details !== null ? details.features.filter((feature) => license.has(feature as C["feature"])) : [],
    limits:
      usable && details !== null
        ? Object.entries(details.limits).map(([key, value]) => [key, String(value)] as const)
        : [],
    portalUrl,
    upgradeUrl,
    supportUrl,
    kinds: state === "unlicensed" ? ["activation"] : ["refresh", "deactivation"],
    notice,
  };
}
