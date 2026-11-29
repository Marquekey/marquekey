import type { MiddlewareHandler } from "hono";
import type { AppEnv, BaseDeps } from "./context.ts";
import { withVendor } from "./db.ts";
import { AppError } from "./errors.ts";
import { apiSiteOf, servedSite, siteHostOf } from "./host-routing.ts";

const RESERVED_VENDOR_SLUGS = ["www", "api", "app", "status", "docs", "confirm", "link", "error"] as const;
const HOST_SCOPED_PATH = /^\/(v1\/(instance|store|portal|public)|brand)\//;

export function isReservedVendorSlug(deps: Pick<BaseDeps, "config">, slug: string): boolean {
  const [ownLabel] = new URL(deps.config.MARQUEKEY_PUBLIC_URL).hostname.split(".");
  return (RESERVED_VENDOR_SLUGS as readonly string[]).includes(slug) || slug === ownLabel;
}

async function vendorOfHost(deps: BaseDeps, hostname: string): Promise<string | null> {
  const site = await servedSite(deps, hostname).catch((error: unknown) => {
    if (error instanceof AppError && error.code === "domain_not_verified") {
      return null;
    }
    throw error;
  });
  return site?.vendorId ?? null;
}

export async function withHostVendor<D extends BaseDeps>(
  deps: D,
  hostname: string,
  vendorId: string,
): Promise<D | null> {
  const hostVendorId = await vendorOfHost(deps, hostname);
  return hostVendorId !== null && hostVendorId !== vendorId ? null : withVendor(deps, vendorId);
}

export const bindHostVendor: MiddlewareHandler<AppEnv> = async (c, next) => {
  const deps = c.var.deps;
  const path = apiSiteOf(c)?.rest ?? c.req.path;
  if (!deps.rowLevelSecurity || !HOST_SCOPED_PATH.test(path)) {
    return next();
  }
  const vendorId = await vendorOfHost(deps, siteHostOf(c));
  if (vendorId !== null) {
    c.set("deps", await withVendor(deps, vendorId));
  }
  return next();
};
