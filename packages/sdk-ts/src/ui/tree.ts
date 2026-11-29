export type Attrs = Readonly<Record<string, string | boolean | undefined>>;
export interface Raw {
  readonly raw: string;
}
export interface Element {
  readonly tag: string;
  readonly attrs: Attrs;
  readonly children: readonly Child[];
}
export type Child = Element | Raw | string | null | false;

const VOID = new Set(["input", "img", "br", "hr", "meta", "link"]);
const ESCAPES: Readonly<Record<string, string>> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

export function h(tag: string, attrs: Attrs = {}, ...children: Child[]): Element {
  return { tag, attrs, children };
}

export function raw(text: string): Raw {
  return { raw: text };
}

function escapeText(text: string): string {
  return text.replace(/[&<>"']/g, (char) => ESCAPES[char] ?? char);
}

function attributes(attrs: Attrs): string {
  let text = "";
  for (const [name, value] of Object.entries(attrs)) {
    if (value === undefined || value === false) {
      continue;
    }
    text += value === true ? ` ${name}` : ` ${name}="${escapeText(value)}"`;
  }
  return text;
}

export function toHtml(node: Child): string {
  if (node === null || node === false) {
    return "";
  }
  if (typeof node === "string") {
    return escapeText(node);
  }
  if ("raw" in node) {
    return node.raw;
  }
  const open = `<${node.tag}${attributes(node.attrs)}>`;
  return VOID.has(node.tag) ? open : `${open}${node.children.map(toHtml).join("")}</${node.tag}>`;
}
