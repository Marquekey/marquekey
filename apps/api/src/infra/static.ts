import { readFile, realpath, stat } from "node:fs/promises";
import { extname, join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import type { Context } from "hono";
import type { App, AppEnv } from "./context.ts";
import { DOCS_MOUNT } from "./docs.ts";
import { AppError } from "./errors.ts";
import { hostAppAt, isPublicHost, publicSiteHost, type ServedSite, servedSite, siteRootAt } from "./host-routing.ts";

export interface StaticMount {
  prefix: string;
  root: string;
  fallback: string | null;
}

const ENCODED_SEPARATOR = /%(2f|5c)/i;
const HASHED_ASSET = /^assets\/[^/]+-[A-Za-z0-9_-]{8,}\.[A-Za-z0-9]+$/;
const IMMUTABLE = "public, max-age=31536000, immutable";
const REVALIDATE = "no-cache";

const CONTENT_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".webp": "image/webp",
  ".jpg": "image/jpeg",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
  ".xml": "application/xml; charset=utf-8",
  ".webmanifest": "application/manifest+json",
  ".map": "application/json; charset=utf-8",
  ".gif": "image/gif",
  ".jpeg": "image/jpeg",
  ".avif": "image/avif",
  ".woff": "font/woff",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".wasm": "application/wasm",
  ".pdf": "application/pdf",
};

function isAssetPath(path: string): boolean {
  return extname(path).toLowerCase() in CONTENT_TYPES;
}

export const DEFAULT_MOUNTS: readonly StaticMount[] = [
  DOCS_MOUNT,
  { prefix: "/dashboard", root: fileURLToPath(new URL("../../../web/dist", import.meta.url)), fallback: "index.html" },
];

async function servableFile(root: string, relative: string): Promise<string | null> {
  const realRoot = await realpath(root).catch(() => null);
  if (!realRoot) {
    return null;
  }
  const candidates =
    relative === "" || relative.endsWith("/") ? [`${relative}index.html`] : [relative, `${relative}/index.html`];
  for (const candidate of candidates) {
    const real = await realpath(join(realRoot, candidate)).catch(() => null);
    if (real?.startsWith(`${realRoot}${sep}`) && (await stat(real)).isFile()) {
      return real;
    }
  }
  return null;
}

function relativePath(path: string, prefix: string): string | null {
  if (path !== prefix && !path.startsWith(`${prefix}/`)) {
    return null;
  }
  if (ENCODED_SEPARATOR.test(path)) {
    return null;
  }
  let decoded: string;
  try {
    decoded = decodeURIComponent(path.slice(prefix.length).replace(/^\/+/, ""));
  } catch {
    return null;
  }
  return decoded.split("/").some((segment) => segment === ".." || segment.includes("\\")) ? null : decoded;
}

async function serveFile(c: Context<AppEnv>, root: string, relative: string, fallback: string | null) {
  const file =
    (await servableFile(root, relative)) ??
    (fallback && !relative.startsWith("assets/") && !isAssetPath(relative) ? await servableFile(root, fallback) : null);
  if (!file) {
    return null;
  }
  const bytes = await readFile(file);
  return c.body(bytes, 200, {
    "content-type": CONTENT_TYPES[extname(file).toLowerCase()] ?? "application/octet-stream",
    "cache-control": HASHED_ASSET.test(relative) ? IMMUTABLE : REVALIDATE,
  });
}

export function registerStatic(app: App, mounts: readonly StaticMount[] = DEFAULT_MOUNTS) {
  for (const mount of mounts) {
    app.get(`${mount.prefix}/*`, async (c, next) => {
      const relative = relativePath(c.req.path, mount.prefix);
      if (relative === null) {
        return next();
      }
      return (await serveFile(c, mount.root, relative, mount.fallback)) ?? next();
    });
  }
}

export interface HostApps {
  portal: string;
  store: string;
}

export const DEFAULT_HOST_APPS: HostApps = {
  portal: fileURLToPath(new URL("../../../portal/dist", import.meta.url)),
  store: fileURLToPath(new URL("../../../store/dist", import.meta.url)),
};

const STORE_BASE = "/store";
const DASHBOARD_HOME = "/dashboard/";
const PORTAL_BASE = "/portal";

function storeRelative(path: string): string | null {
  const relative = relativePath(path.startsWith(`${STORE_BASE}/`) ? path.slice(STORE_BASE.length) : path, "");
  if (relative === null) {
    return null;
  }
  return relative;
}

export type SiteResolver = (c: Context<AppEnv>, hostname: string) => Promise<ServedSite | null>;

const resolveSite: SiteResolver = (c, hostname) => servedSite(c.var.deps, hostname);

const SITE_ROOT_META = "site-root";
const BRAND_HREF = 'href="/brand/';

function withSiteRoot(html: string, root: string): string {
  return html
    .replace("<head>", `<head><meta name="${SITE_ROOT_META}" content="${root}">`)
    .replaceAll(BRAND_HREF, `href="${root}/brand/`);
}

async function servePublicSite(c: Context<AppEnv>, appRoot: string, root: string, rest: string) {
  const relative = relativePath(rest, "");
  if (relative === null) {
    return null;
  }
  if (isAssetPath(relative)) {
    return serveFile(c, appRoot, relative, null);
  }
  const index = await servableFile(appRoot, "index.html");
  if (!index) {
    return null;
  }
  return c.body(withSiteRoot(await readFile(index, "utf8"), root), 200, {
    "content-type": CONTENT_TYPES[".html"] ?? "text/html",
    "cache-control": REVALIDATE,
  });
}

const PUBLIC_ASSET_MOUNTS = [
  { prefix: STORE_BASE, app: "store" },
  { prefix: PORTAL_BASE, app: "portal" },
] as const;

async function servePublicHost(c: Context<AppEnv>, roots: HostApps, resolve: SiteResolver, hostname: string) {
  for (const mount of PUBLIC_ASSET_MOUNTS) {
    const relative = relativePath(c.req.path, mount.prefix);
    if (relative?.startsWith("assets/")) {
      return serveFile(c, roots[mount.app], relative, null);
    }
  }
  const site = siteRootAt(c.req.path, true);
  if (!site?.vendorSlug || !site.app) {
    return null;
  }
  if (!(await resolve(c, publicSiteHost(hostname, site.vendorSlug)))) {
    return null;
  }
  return servePublicSite(c, roots[site.app], site.root, site.rest);
}

export function registerHostApps(app: App, roots: HostApps = DEFAULT_HOST_APPS, resolve = resolveSite) {
  app.get("*", async (c, next) => {
    const hostname = new URL(c.req.url).hostname;
    if (c.req.path.startsWith("/v1/") || c.req.path.startsWith("/scim/")) {
      return next();
    }
    if (isPublicHost(c, hostname)) {
      if (c.req.path === "/") {
        return c.redirect(DASHBOARD_HOME, 302);
      }
      return (await servePublicHost(c, roots, resolve, hostname)) ?? next();
    }
    const site = await resolve(c, hostname).catch((error: unknown) => {
      if (error instanceof AppError) {
        return null;
      }
      throw error;
    });
    const served = site && hostAppAt(site, c.req.path);
    if (served) {
      const relative = relativePath(c.req.path, served.prefix);
      return relative === null ? next() : ((await serveFile(c, roots.portal, relative, "index.html")) ?? next());
    }
    if (!site?.servesStore) {
      return next();
    }
    const relative = storeRelative(c.req.path);
    if (relative === null) {
      return next();
    }
    const isPage = !isAssetPath(relative);
    return (await serveFile(c, roots.store, relative, isPage ? "index.html" : null)) ?? next();
  });
}
