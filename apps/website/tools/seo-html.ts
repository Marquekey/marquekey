export function decodeHtml(value: string): string {
  return value
    .replace(/&#(x[\da-f]+|\d+);/gi, (_, number: string) =>
      String.fromCodePoint(number.startsWith("x") ? Number.parseInt(number.slice(1), 16) : Number(number)),
    )
    .replaceAll("&quot;", '"')
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&");
}

export function attributes(tag: string): Record<string, string> {
  return Object.fromEntries(
    [...tag.matchAll(/([\w:-]+)\s*=\s*"([^"]*)"/g)].map((match) => [match[1], decodeHtml(match[2] ?? "")]),
  );
}

export function escapeXml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

export function jsonLdItems(html: string): Record<string, unknown>[] {
  return [...html.matchAll(/<script\b[^>]*type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g)].flatMap(
    (match) => {
      const data = JSON.parse(match[1] ?? "{}") as Record<string, unknown>;
      return Array.isArray(data["@graph"]) ? (data["@graph"] as Record<string, unknown>[]) : [data];
    },
  );
}
