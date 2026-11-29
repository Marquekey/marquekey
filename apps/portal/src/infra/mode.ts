import { goTo } from "@marquekey/ui/go-to.ts";
import { startsWithSegment } from "@marquekey/ui/path-segment.ts";

export const MOUNT = "/portal";
const TEST_SEGMENT = "/test";
const SITE_ROOT_META = 'meta[name="site-root"]';

export function isTestPath(pathname: string): boolean {
  return startsWithSegment(pathname, TEST_SEGMENT);
}

function siteRoot(): string | null {
  return document.querySelector(SITE_ROOT_META)?.getAttribute("content") ?? null;
}

export function mountOf(pathname: string): "" | typeof MOUNT {
  const rest = isTestPath(pathname) ? pathname.slice(TEST_SEGMENT.length) : pathname;
  return startsWithSegment(rest, MOUNT) ? MOUNT : "";
}

export function portalBasepath(pathname: string, root = siteRoot()): string {
  return root ?? `${isTestPath(pathname) ? TEST_SEGMENT : ""}${mountOf(pathname)}`;
}

export function homeHref(pathname = window.location.pathname, root = siteRoot()): string {
  return `${portalBasepath(pathname, root)}/`;
}

export function leaveTo(url: string) {
  goTo(url, homeHref());
}

export function apiPath(path: string, root = siteRoot()): string {
  return `${root ?? ""}${path}`;
}
