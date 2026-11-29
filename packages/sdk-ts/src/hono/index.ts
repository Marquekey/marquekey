import type { Context, Handler, MiddlewareHandler } from "hono";
import {
  featureRefusal,
  type GuardOptions,
  LICENSE_STATE_HEADER,
  limitRefusal,
  publicState,
  type Refusal,
  resolveLicense,
  type StateOptions,
} from "../guard.ts";
import type { CatalogTypes } from "../types.ts";

export type { GuardOptions, PublicLicenseState, StateOptions } from "../guard.ts";

function refuse(c: Context, refusal: Refusal): Response {
  return c.json(refusal.body, refusal.status);
}

export function requireFeature<C extends CatalogTypes = CatalogTypes>(
  feature: C["feature"],
  options: GuardOptions<C>,
): MiddlewareHandler {
  return async (c, next) => {
    const license = resolveLicense(options.license);
    const refusal = featureRefusal(license, feature, options);
    if (refusal !== null) {
      return refuse(c, refusal);
    }
    if (license.state === "grace") {
      c.header(LICENSE_STATE_HEADER, "grace");
    }
    await next();
  };
}

export function requireLimit<C extends CatalogTypes = CatalogTypes>(
  key: C["limit"],
  current: (c: Context) => number | Promise<number>,
  options: GuardOptions<C>,
): MiddlewareHandler {
  return async (c, next) => {
    const license = resolveLicense(options.license);
    const refusal = limitRefusal(license, key, await current(c), options);
    if (refusal !== null) {
      return refuse(c, refusal);
    }
    if (license.state === "grace") {
      c.header(LICENSE_STATE_HEADER, "grace");
    }
    await next();
  };
}

export function licenseState<C extends CatalogTypes = CatalogTypes>(options: StateOptions<C>): Handler {
  return (c) => {
    c.header("Cache-Control", "no-store");
    return c.json(publicState(resolveLicense(options.license)));
  };
}
