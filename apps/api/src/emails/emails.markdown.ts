const OPEN = "";
const CLOSE = "";
const PLACEHOLDER = new RegExp(`${OPEN}(\\d+)${CLOSE}`, "g");
const VARIABLE = /\{\{([^{}]*)\}\}/g;
const SAFE_LINK = /^(https?:\/\/|mailto:)/i;
const ENTITIES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => ENTITIES[character] ?? character);
}

export function variablesIn(source: string): string[] {
  return [...source.matchAll(VARIABLE)].map((match) => (match[1] ?? "").trim());
}

interface Parsed {
  source: string;
  values: string[];
}

const LINK = /\[([^\]]+)\]\(([^)\s]+)\)/g;

function hasEmptyLink(block: string, values: readonly string[]): boolean {
  return [...block.matchAll(LINK)].some(
    (match) => (match[2] ?? "").replace(PLACEHOLDER, (_, index: string) => values[Number(index)] ?? "") === "",
  );
}

function withPlaceholders(source: string, values: Readonly<Record<string, string>>): Parsed {
  const filled: string[] = [];
  const clean = source.replaceAll(OPEN, "").replaceAll(CLOSE, "");
  const replaced = clean.replace(VARIABLE, (_, name: string) => {
    filled.push(values[name.trim()] ?? "");
    return `${OPEN}${filled.length - 1}${CLOSE}`;
  });
  const parts = replaced.split(/(\n{2,})/);
  const kept: string[] = [];
  for (let index = 0; index < parts.length; index += 2) {
    const block = parts[index] ?? "";
    if (hasEmptyLink(block, filled)) {
      continue;
    }
    if (kept.length > 0) {
      kept.push(parts[index - 1] ?? "\n\n");
    }
    kept.push(block);
  }
  return { source: kept.join(""), values: filled };
}

function inline(line: string, linkColor: string): string {
  return escapeHtml(line)
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, `<a href="$2" style="color:${escapeHtml(linkColor)}">$1</a>`)
    .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
    .replace(/\*(.+?)\*/g, "<em>$1</em>");
}

function blockHtml(block: string, linkColor: string): string {
  const lines = block.split("\n");
  if (lines.every((line) => /^[-*] /.test(line))) {
    return `<ul>${lines.map((line) => `<li>${inline(line.slice(2), linkColor)}</li>`).join("")}</ul>`;
  }
  const heading = /^(#{1,3}) (.*)$/.exec(block);
  if (heading && !block.includes("\n")) {
    return `<h2 style="margin:24px 0 8px;font-size:18px">${inline(heading[2] ?? "", linkColor)}</h2>`;
  }
  return `<p style="margin:0 0 16px">${lines.map((line) => inline(line, linkColor)).join("<br>")}</p>`;
}

function resolveHref(href: string, values: readonly string[]): string {
  const first = href.startsWith(OPEN) ? (values[Number(/^(\d+)/.exec(href)?.[1])] ?? "") : href;
  if (!SAFE_LINK.test(first)) {
    return "#";
  }
  return href.replace(PLACEHOLDER, (_, index: string) => escapeHtml(values[Number(index)] ?? ""));
}

function fillText(html: string, values: readonly string[]): string {
  return html.replace(PLACEHOLDER, (_, index: string) =>
    escapeHtml(values[Number(index)] ?? "").replaceAll("\n", "<br>"),
  );
}

export function markdownToHtml(source: string, values: Readonly<Record<string, string>>, linkColor: string): string {
  const parsed = withPlaceholders(source.replaceAll("\r\n", "\n"), values);
  const html = parsed.source
    .split(/\n{2,}/)
    .map((block) => block.trim())
    .filter((block) => block.length > 0)
    .map((block) => blockHtml(block, linkColor))
    .join("\n")
    .replace(/href="([^"]*)"/g, (_, href: string) => `href="${resolveHref(href, parsed.values)}"`);
  return fillText(html, parsed.values);
}

export function markdownToText(source: string, values: Readonly<Record<string, string>>): string {
  const parsed = withPlaceholders(source.replaceAll("\r\n", "\n"), values);
  return parsed.source
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, label: string, url: string) =>
      label === url ? url : `${label}: ${url}`,
    )
    .replace(/\*\*(.+?)\*\*/g, "$1")
    .replace(/\*(.+?)\*/g, "$1")
    .replace(/^#{1,3} /gm, "")
    .replace(PLACEHOLDER, (_, index: string) => parsed.values[Number(index)] ?? "");
}

export function plainSubject(source: string, values: Readonly<Record<string, string>>): string {
  return source
    .replace(VARIABLE, (_, name: string) => values[name.trim()] ?? "")
    .replace(/\s+/g, " ")
    .trim();
}
