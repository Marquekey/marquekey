import type { Context } from "hono";
import type { AppEnv } from "./context.ts";
import { AppError } from "./errors.ts";
import { isPublicHost, servedSite } from "./host-routing.ts";

const SITE_API = /^(\/test)?\/(v1\/(store|portal|public)|brand)\//;
const NOT_A_PAGE = /^(\/test)?\/(v1|scim|\.well-known)\//;
const UNSERVED_CODES: readonly string[] = ["not_found", "domain_not_verified"];
const NEUTRAL_BODY = "Not found";

function isSiteSurface(path: string): boolean {
  return SITE_API.test(path) || !NOT_A_PAGE.test(path);
}

async function servesNoSite(c: Context<AppEnv>): Promise<boolean> {
  try {
    return (await servedSite(c.var.deps, new URL(c.req.url).hostname)) === null;
  } catch (failure) {
    return failure instanceof AppError;
  }
}

export async function neutralNotFound(c: Context<AppEnv>, error: AppError): Promise<Response | null> {
  if (!UNSERVED_CODES.includes(error.code) || !c.var.deps || isPublicHost(c) || !isSiteSurface(c.req.path)) {
    return null;
  }
  return (await servesNoSite(c)) ? c.body(NEUTRAL_BODY, 404, { "content-type": "text/plain; charset=utf-8" }) : null;
}
