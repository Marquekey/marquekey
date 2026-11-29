import type { MessageDescriptor } from "@lingui/core";
import type { Permission } from "@marquekey/platform/roles";
import type { Mode } from "@marquekey/ui/mode-switch.tsx";
import type { DiscoveredPage, PageModule } from "@marquekey/ui/page-modules.ts";
import type { LucideIcon } from "lucide-react";
import type { Capability } from "../capabilities/capabilities.queries.ts";
import type { OperationRule } from "../permissions/permissions.queries.ts";
import { canDo, hasAccess, ruleAllows, type Subject, subjectOf } from "./can.ts";
import type { Role } from "./session.ts";

const NAV_SECTIONS = [
  "home",
  "products",
  "sales",
  "brand",
  "customers",
  "reports",
  "developers",
  "organization",
  "enterprise",
] as const;

type NavSection = (typeof NAV_SECTIONS)[number];

export interface NavEntry {
  section: NavSection;
  label: MessageDescriptor;
  icon: LucideIcon;
  isOperatorOnly?: boolean;
  isCloudOnly?: boolean;
  capability?: Capability;
}

export interface WebPageModule extends PageModule {
  nav?: NavEntry;
  access?: "public";
  permission?: Permission;
  operation?: string;
}

export function navItemsOf(pages: readonly DiscoveredPage<WebPageModule>[]) {
  return pages
    .flatMap((page) =>
      page.module.nav
        ? [
            {
              path: page.path,
              permission: page.module.permission,
              ...(page.module.operation ? { operation: page.module.operation } : {}),
              ...page.module.nav,
            },
          ]
        : [],
    )
    .sort((a, b) => NAV_SECTIONS.indexOf(a.section) - NAV_SECTIONS.indexOf(b.section) || a.path.localeCompare(b.path));
}

export type NavItem = ReturnType<typeof navItemsOf>[number];

export interface PageAccess {
  permission: Permission | null;
  operation: string | null;
}

export interface PageGate extends PageAccess {
  isOperatorOnly: boolean;
  isCloudOnly: boolean;
}

export interface AccessContext {
  subject: Subject;
  mode: Mode;
  productId: string | null;
  rules: ReadonlyMap<string, OperationRule> | null;
}

export function canOpen(page: PageAccess, context: AccessContext): boolean {
  const { subject, mode, productId, rules } = context;
  if (page.operation !== null && rules !== null) {
    return ruleAllows(rules.get(page.operation), subject, mode, true, productId);
  }
  return page.permission === null || canDo(subject, mode, page.permission, "read", "mode", productId);
}

export function pageStateOf(
  page: PageGate | null,
  context: AccessContext & { isOperator: boolean; isCloud: boolean },
): "open" | "notFound" | "operatorOnly" | "denied" {
  if (page === null) {
    return "open";
  }
  if (page.isCloudOnly && !context.isCloud) {
    return "notFound";
  }
  if (page.isOperatorOnly && !context.isOperator) {
    return "operatorOnly";
  }
  return canOpen(page, context) ? "open" : "denied";
}

export function navFor(
  items: readonly NavItem[],
  subject: Subject | Role,
  mode: Mode,
  isOperator: boolean,
  isCloud = false,
  productId: string | null = null,
  rules: ReadonlyMap<string, OperationRule> | null = null,
): NavItem[] {
  const who = typeof subject === "string" ? subjectOf({ role: subject, resellerId: null }) : subject;
  return items.filter((item) => {
    if (item.isCloudOnly && !isCloud) {
      return false;
    }
    if (item.isOperatorOnly) {
      return isOperator;
    }
    const page = { permission: item.permission ?? null, operation: item.operation ?? null };
    return hasAccess(who) && canOpen(page, { subject: who, mode, productId, rules });
  });
}

export const RESELLER_NAV_PATHS: readonly string[] = [
  "/customers",
  "/licenses",
  "/activations",
  "/plans",
  "/sales/resellers",
  "/sales/orders",
  "/sales/pricing",
  "/sales/subscriptions",
  "/sales/stripe",
  "/emails",
  "/texts",
  "/brand",
  "/brand/domains",
  "/developers/api-keys",
  "/developers/webhooks",
  "/developers/events",
];

const VENDOR_ONLY_EXTRA_PATHS: readonly string[] = ["/onboarding"];

export const RESELLER_HOME = "/licenses";

export function homeOf(isReseller: boolean): string {
  return isReseller ? RESELLER_HOME : "/";
}

function isUnder(pathname: string, path: string) {
  return pathname === path || pathname.startsWith(`${path}/`);
}

export function resellerNavFor(items: readonly NavItem[]): NavItem[] {
  return items.filter((item) => RESELLER_NAV_PATHS.includes(item.path));
}

export function isVendorOnlyPath(items: readonly NavItem[], pathname: string): boolean {
  if (pathname === "/" || VENDOR_ONLY_EXTRA_PATHS.some((path) => isUnder(pathname, path))) {
    return true;
  }
  const owner = items
    .filter((item) => item.path !== "/" && isUnder(pathname, item.path))
    .sort((a, b) => b.path.length - a.path.length)[0];
  return owner !== undefined && !RESELLER_NAV_PATHS.includes(owner.path);
}

export function permissionPatternsOf(pages: readonly DiscoveredPage<WebPageModule>[]) {
  return pages.flatMap((page) =>
    page.module.permission || page.module.operation || page.module.nav?.isOperatorOnly || page.module.nav?.isCloudOnly
      ? [
          {
            pattern: new RegExp(`^${page.path.replace(/\$[A-Za-z]+/g, "[^/]+")}/?$`),
            permission: page.module.permission ?? null,
            operation: page.module.operation ?? null,
            isOperatorOnly: page.module.nav?.isOperatorOnly === true,
            isCloudOnly: page.module.nav?.isCloudOnly === true,
          },
        ]
      : [],
  );
}

export function pageAccessOf(patterns: ReturnType<typeof permissionPatternsOf>, pathname: string): PageGate | null {
  const entry = patterns.find((candidate) => candidate.pattern.test(pathname));
  return entry
    ? {
        permission: entry.permission,
        operation: entry.operation,
        isOperatorOnly: entry.isOperatorOnly,
        isCloudOnly: entry.isCloudOnly,
      }
    : null;
}

export function permissionOf(patterns: ReturnType<typeof permissionPatternsOf>, pathname: string): Permission | null {
  return pageAccessOf(patterns, pathname)?.permission ?? null;
}

export function navActiveOf(paths: readonly string[], path: string, pathname: string) {
  const narrower = paths.filter((other) => other !== path && other.startsWith(`${path}/`));
  const within = (other: string) => pathname === other || pathname.startsWith(`${other}/`);
  const isCurrent = narrower.length > 0 && pathname.startsWith(`${path}/`) && !narrower.some((other) => within(other));
  return { exact: narrower.length > 0, current: isCurrent || pathname === path };
}
