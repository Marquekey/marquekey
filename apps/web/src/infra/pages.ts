import type { Mode } from "@marquekey/ui/mode-switch.tsx";
import { collectPages } from "@marquekey/ui/page-modules.ts";
import type { OperationRule } from "../permissions/permissions.queries.ts";
import type { Subject } from "./can.ts";
import {
  navFor as filterNav,
  isVendorOnlyPath,
  navItemsOf,
  pageAccessOf,
  permissionPatternsOf,
  resellerNavFor,
  type WebPageModule,
} from "./nav.ts";

export type { NavEntry, WebPageModule } from "./nav.ts";

export const pages = collectPages(
  import.meta.glob<WebPageModule>(["../*/*.page.tsx", "../enterprise/*/*.page.tsx"], { eager: true }),
);

const navItems = navItemsOf(pages);

export const PUBLIC_PATHS = new Set(pages.filter((page) => page.module.access === "public").map((page) => page.path));

const PUBLIC_PATTERNS = pages
  .filter((page) => page.module.access === "public")
  .map((page) => new RegExp(`^${page.path.replace(/\$[A-Za-z]+/g, "[^/]+")}/?$`));

export function isPublicPathname(pathname: string): boolean {
  return PUBLIC_PATTERNS.some((pattern) => pattern.test(pathname));
}

const PATTERNS = permissionPatternsOf(pages);

export function navFor(
  subject: Subject,
  mode: Mode,
  isOperator: boolean,
  isCloud: boolean,
  productId: string | null,
  rules: ReadonlyMap<string, OperationRule>,
) {
  const items = filterNav(navItems, subject, mode, isOperator, isCloud, productId, rules);
  return subject.isReseller ? resellerNavFor(items) : items;
}

export function isVendorOnlyPathname(pathname: string) {
  return isVendorOnlyPath(navItems, pathname);
}

export function pageAccessOfPath(pathname: string) {
  return pageAccessOf(PATTERNS, pathname);
}
