import { brandedMessage, sdkMessage } from "./messages/index.ts";
import type { CatalogTypes, License, LicenseState } from "./types.ts";

export const LICENSE_STATE_HEADER = "Marquekey-License-State";

export type GuardStatus = 402 | 403;
export type LicenseSource<C extends CatalogTypes = CatalogTypes> = License<C> | (() => License<C>);

export interface GuardOptions<C extends CatalogTypes = CatalogTypes> {
  license: LicenseSource<C>;
  status?: GuardStatus;
  locale?: string;
}

export interface StateOptions<C extends CatalogTypes = CatalogTypes> {
  license: LicenseSource<C>;
}

export interface PublicLicenseState {
  state: LicenseState;
  features: string[];
  limits: Record<string, number>;
  upgradeUrls: Record<string, string>;
  expiresAt: string | null;
  graceUntil: string | null;
}

export interface Refusal {
  status: GuardStatus;
  body: Record<string, unknown>;
}

export function resolveLicense<C extends CatalogTypes>(source: LicenseSource<C>): License<C> {
  return typeof source === "function" ? source() : source;
}

export function publicState<C extends CatalogTypes>(license: License<C>): PublicLicenseState {
  const { details } = license;
  const url = license.upgradeUrl();
  const usable =
    details !== null && (license.state === "valid" || license.state === "grace" || license.state === "paused");
  return {
    state: license.state,
    features: usable ? details.features.filter((feature) => license.has(feature as C["feature"])) : [],
    limits: usable ? { ...details.limits } : {},
    upgradeUrls: url === null ? {} : { default: url },
    expiresAt: details?.expiresAt ?? null,
    graceUntil: details?.graceUntil ?? null,
  };
}

export function tidy(text: string | undefined): string {
  return (text ?? "").replace(/ {2,}/g, " ").replace(/ +([.,])/g, "$1");
}

function paramsOf(license: License, extra: Record<string, string | number>): Record<string, string | number> {
  const { branding } = license;
  return {
    vendorName: branding?.name ?? "",
    upgradeUrl: license.upgradeUrl() ?? branding?.links.storeUrl ?? "",
    supportUrl: branding?.links.supportUrl ?? "",
    ...extra,
  };
}

export function featureRefusal<C extends CatalogTypes>(
  license: License<C>,
  feature: string,
  options: GuardOptions<C>,
): Refusal | null {
  if (license.has(feature as C["feature"])) {
    return null;
  }
  const message = brandedMessage("sdk.featureNotLicensed", {
    texts: license.branding?.texts,
    locale: options.locale ?? license.branding?.locale,
    params: paramsOf(license, { feature }),
  });
  return {
    status: options.status ?? 402,
    body: {
      code: "feature_not_licensed",
      feature,
      upgradeUrl: license.upgradeUrl(feature as C["feature"]),
      message: tidy(message),
    },
  };
}

export function limitRefusal<C extends CatalogTypes>(
  license: License<C>,
  key: string,
  current: number,
  options: GuardOptions<C>,
): Refusal | null {
  const max = license.limit(key as C["limit"]);
  if (current < max) {
    return null;
  }
  const message = sdkMessage(
    "limit_reached",
    options.locale ?? license.branding?.locale,
    paramsOf(license, { limitLabel: key, n: max }),
  );
  return {
    status: options.status ?? 402,
    body: {
      code: "limit_reached",
      limit: key,
      max,
      current,
      upgradeUrl: license.upgradeUrl(),
      message: tidy(message),
    },
  };
}
