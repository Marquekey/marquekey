const ALLOWED_PROTOCOLS = new Set(["https:", "mailto:"]);
const CONTROL_OR_WHITESPACE = /[\p{Cc}\s]/u;

export function safeHref(url: string | null | undefined): string | null {
  if (!url || CONTROL_OR_WHITESPACE.test(url)) {
    return null;
  }
  if (url.startsWith("/") && !url.startsWith("//") && !url.startsWith("/\\")) {
    return url;
  }
  try {
    return ALLOWED_PROTOCOLS.has(new URL(url).protocol) ? url : null;
  } catch {
    return null;
  }
}
