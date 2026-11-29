import type { NextFunction, Request, RequestHandler, Response } from "express";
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

function guard(check: (req: Request) => Promise<{ refusal: Refusal | null; grace: boolean }>): RequestHandler {
  return (req: Request, res: Response, next: NextFunction) => {
    check(req).then(({ refusal, grace }) => {
      if (refusal !== null) {
        res.status(refusal.status).json(refusal.body);
        return;
      }
      if (grace) {
        res.setHeader(LICENSE_STATE_HEADER, "grace");
      }
      next();
    }, next);
  };
}

export function requireFeature<C extends CatalogTypes = CatalogTypes>(
  feature: C["feature"],
  options: GuardOptions<C>,
): RequestHandler {
  return guard(async () => {
    const license = resolveLicense(options.license);
    return { refusal: featureRefusal(license, feature, options), grace: license.state === "grace" };
  });
}

export function requireLimit<C extends CatalogTypes = CatalogTypes>(
  key: C["limit"],
  current: (req: Request) => number | Promise<number>,
  options: GuardOptions<C>,
): RequestHandler {
  return guard(async (req) => {
    const license = resolveLicense(options.license);
    return { refusal: limitRefusal(license, key, await current(req), options), grace: license.state === "grace" };
  });
}

export function licenseState<C extends CatalogTypes = CatalogTypes>(options: StateOptions<C>): RequestHandler {
  return (_req, res, next) => {
    try {
      res.setHeader("Cache-Control", "no-store");
      res.json(publicState(resolveLicense(options.license)));
    } catch (error) {
      next(error);
    }
  };
}
