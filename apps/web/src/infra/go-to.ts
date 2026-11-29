import { safeHref } from "@marquekey/ui/safe-href.ts";

export function navigableUrl(url: string | null | undefined): string | null {
  const href = safeHref(url);
  return href !== null && (href.startsWith("https://") || href.startsWith("/")) ? href : null;
}

export function goTo(url: string | null | undefined) {
  const href = navigableUrl(url);
  if (href !== null) {
    window.location.assign(href);
  }
}
