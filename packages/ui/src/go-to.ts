import { safeHref } from "./safe-href.ts";

export function goTo(url: string, fallback: string) {
  window.location.assign(safeHref(url) ?? fallback);
}
