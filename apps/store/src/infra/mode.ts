import { goTo } from "@marquekey/ui/go-to.ts";
import { startsWithSegment } from "@marquekey/ui/path-segment.ts";

const TEST_PREFIX = "/test";
const MOUNT = "/store";
const SITE_ROOT_META = 'meta[name="site-root"]';

export function isTestPath(pathname: string): boolean {
  return startsWithSegment(pathname, TEST_PREFIX);
}

function siteRoot(): string | null {
  return document.querySelector(SITE_ROOT_META)?.getAttribute("content") ?? null;
}

export function storeBasepath(pathname: string, root = siteRoot()): string {
  if (root !== null) {
    return root;
  }
  const prefix = isTestPath(pathname) ? TEST_PREFIX : "";
  return startsWithSegment(pathname.slice(prefix.length), MOUNT) ? `${prefix}${MOUNT}` : prefix;
}

export function homeHref(pathname = window.location.pathname, root = siteRoot()): string {
  return `${storeBasepath(pathname, root)}/`;
}

export function leaveTo(url: string) {
  goTo(url, homeHref());
}

export function apiPath(path: string, root = siteRoot()): string {
  return `${root ?? ""}${path}`;
}

export function apiRoot(pathname: string, root = siteRoot()): string {
  return root ?? (isTestPath(pathname) ? TEST_PREFIX : "");
}
