import { readFileSync } from "node:fs";
import ts from "typescript";
import { listFiles } from "./files.ts";

const TEXT_ATTRIBUTES = new Set(["title", "placeholder", "aria-label", "alt", "label", "description", "hint"]);
const TRANSLATION_CALLS = new Set(["t", "msg", "plural", "select", "selectOrdinal", "defineMessage", "_"]);
const IGNORED_CALLS = new Set([
  "cn",
  "cva",
  "clsx",
  "twMerge",
  "Error",
  "TypeError",
  "RangeError",
  "log",
  "warn",
  "error",
  "debug",
  "info",
  "assert",
  "ok",
  "equal",
  "deepEqual",
  "match",
  "defineRoute",
  "problems",
  "openapi",
  "registerComponent",
  "describe",
  "test",
  "it",
  "sql",
  "recordEvent",
  "enqueue",
  "fetch",
  "open",
  "docsPath",
  "localStorage",
  "sessionStorage",
  "setAttribute",
  "querySelector",
  "querySelectorAll",
  "getElementById",
  "matchMedia",
  "RegExp",
  "URL",
  "URLSearchParams",
  "Date",
  "Intl",
  "DateTimeFormat",
  "NumberFormat",
  "RelativeTimeFormat",
  "Collator",
  "regex",
  "enum",
  "literal",
  "startsWith",
  "endsWith",
  "includes",
  "replace",
  "replaceAll",
  "split",
  "indexOf",
  "lastIndexOf",
  "padStart",
  "padEnd",
  "join",
  "atob",
  "btoa",
  "createElement",
  "createElementNS",
  "setRequestHeader",
  "redirect",
  "navigate",
  "Link",
  "useSearch",
  "queryOptions",
  "queryKey",
  "invalidateQueries",
  "setQueryData",
  "removeQueries",
  "getQueryData",
  "useQuery",
  "useMutation",
  "set",
  "get",
  "has",
  "delete",
  "append",
  "subscribe",
  "unsubscribe",
  "emit",
  "on",
  "off",
  "addEventListener",
  "removeEventListener",
  "dispatchEvent",
  "scrollIntoView",
  "focus",
]);
const IGNORED_ATTRIBUTES = new Set([
  "className",
  "class",
  "id",
  "name",
  "type",
  "key",
  "href",
  "to",
  "src",
  "d",
  "viewBox",
  "fill",
  "stroke",
  "role",
  "data-testid",
  "data-slot",
  "data-state",
  "data-status",
  "autoComplete",
  "inputMode",
  "pattern",
  "rel",
  "target",
  "value",
  "defaultValue",
  "htmlFor",
  "method",
  "action",
  "encType",
  "accept",
  "lang",
  "dir",
  "style",
  "width",
  "height",
  "x",
  "y",
  "cx",
  "cy",
  "r",
  "points",
  "transform",
  "xmlns",
  "aria-hidden",
  "aria-describedby",
  "aria-labelledby",
  "aria-controls",
  "aria-current",
  "aria-live",
  "aria-orientation",
  "aria-haspopup",
  "aria-expanded",
  "aria-selected",
  "aria-sort",
  "data-variant",
  "data-size",
  "data-side",
  "data-align",
  "data-orientation",
  "search",
  "params",
  "activeOptions",
  "preload",
  "help",
  "path",
  "field",
  "unit",
  "format",
  "variant",
  "size",
  "side",
  "align",
  "orientation",
  "icon",
  "prefix",
  "suffix",
  "code",
  "kind",
  "mode",
  "status",
  "color",
  "scheme",
  "theme",
  "testid",
  "permission",
  "capability",
  "provider",
  "engine",
  "slot",
]);
const SKIPPED_PATHS = [
  /\.fake\.ts$/,
  /\.test-lab\.ts$/,
  /\.lab\.ts$/,
  /\/cloud-costs\/cloud-costs\.report\.ts$/,
  /\/infra\/config\.ts$/,
  /\/nodes\/nodes\.providers\.(hetzner|digitalocean|scaleway|linode)\.ts$/,
  /\.lab-server\.ts$/,
  /\.test\.tsx?$/,
  /\.test-[^/]*\.ts$/,
  /\.d\.ts$/,
  /\/testdata\//,
  /\/testing\.ts$/,
  /\/infra\/runtime\//,
  /\/admin\.ts$/,
  /\/admin-[^/]*\.ts$/,
  /\/scripts\//,
  /\/templates\//,
  /\/compose\/compose\.schema\.ts$/,
  /\/docs\/docs\.sections\.ts$/,
  /\/scim\/scim\.discovery\.ts$/,
  /(^|\/)start-failed\.ts$/,
];
const TAILWIND_TOKEN = /^!?-?(\[[^\]]*\]|[a-z0-9]+(:[a-z0-9-]+)?)([-/:.][a-z0-9![\]/.%()&*>_~#,'"=]*)*$/i;
const BARE_UTILITIES = new Set([
  "flex",
  "grid",
  "block",
  "hidden",
  "inline",
  "contents",
  "relative",
  "absolute",
  "fixed",
  "sticky",
  "static",
  "truncate",
  "italic",
  "uppercase",
  "lowercase",
  "capitalize",
  "underline",
  "container",
  "border",
  "rounded",
  "shadow",
  "transition",
  "animate",
  "sr-only",
  "isolate",
  "invisible",
  "visible",
  "resize",
  "ring",
  "outline",
  "antialiased",
  "overflow",
  "shrink",
  "grow",
  "flex-1",
  "w-full",
  "h-full",
  "group",
  "peer",
  "prose",
  "font-mono",
  "font-sans",
  "tabular-nums",
  "whitespace-nowrap",
  "break-words",
  "break-all",
  "select-none",
  "cursor-pointer",
  "cursor-default",
  "pointer-events-none",
  "table",
  "list-disc",
  "list-none",
  "appearance-none",
  "divide-y",
  "divide-x",
  "min-w-0",
  "min-h-0",
]);
const NON_TEXT = [
  /\.(txt|json|md|env)$/,
  /^https?:\/\//,
  /^\//,
  /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS) /,
  /^[A-Za-z0-9_.-]+@[A-Za-z0-9.-]+$/,
  /^[MLHVCSQTAZmlhvcsqtaz0-9 ,.\-eE]+$/,
  /^[\d\s.,:;%+\-/*=<>()[\]{}|&!?#$@^~`'"_\\]+$/,
  /^[a-z0-9_.-]+(:[a-z0-9_.-]+)+$/,
  /^[A-Z0-9_]+$/,
  /^application\/|^text\/|^image\/|^multipart\//,
  /^[a-z]{2,3}(-[A-Z]{2})?$/,
  /^\d{4}-\d{2}-\d{2}/,
  /^#[0-9a-fA-F]{3,8}$/,
  /^[a-z0-9]+(-[a-z0-9]+)*$/,
  /^[a-z0-9]+([._-][a-z0-9]+)+$/,
  /^\$\{/,
  /^\{\{/,
];
const ALLOWED_TEXT = new Set([
  "Request failed with status",
  "GitHub",
  "Google",
  "TOTP",
  "UTC",
  "Grafana Loki",
  "Better Stack",
]);

type Problem = { file: string; line: number; text: string };

function hasLetters(text: string): boolean {
  return /\p{L}/u.test(text);
}

function isTailwindClasses(text: string): boolean {
  const tokens = text.trim().split(/\s+/);
  return (
    tokens.every((token) => BARE_UTILITIES.has(token) || /[-:[\]/.]/.test(token)) &&
    tokens.every((token) => TAILWIND_TOKEN.test(token))
  );
}

function looksLikeText(text: string): boolean {
  const trimmed = text.trim();
  if (!hasLetters(trimmed) || !/\s/.test(trimmed)) {
    return false;
  }
  if (ALLOWED_TEXT.has(trimmed) || NON_TEXT.some((pattern) => pattern.test(trimmed))) {
    return false;
  }
  return !isTailwindClasses(trimmed);
}

function callName(node: ts.CallExpression | ts.NewExpression | ts.TaggedTemplateExpression): string | null {
  const callee = ts.isTaggedTemplateExpression(node) ? node.tag : node.expression;
  if (ts.isIdentifier(callee)) {
    return callee.text;
  }
  if (ts.isPropertyAccessExpression(callee)) {
    return callee.name.text;
  }
  return null;
}

function isMessageDescriptor(literal: ts.Node): boolean {
  const call = literal.parent;
  return (
    ts.isObjectLiteralExpression(literal) &&
    call !== undefined &&
    ts.isCallExpression(call) &&
    (callName(call) === "msg" || callName(call) === "defineMessage")
  );
}

// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: one walk up the tree lists every place where a literal is not visible text
function isInsideTranslation(node: ts.Node): boolean {
  let current: ts.Node | undefined = node.parent;
  let isInsideJsx = false;
  while (current) {
    if (ts.isJsxElement(current) || ts.isJsxSelfClosingElement(current) || ts.isJsxFragment(current)) {
      isInsideJsx = true;
    }
    if (ts.isJsxElement(current)) {
      const tag = current.openingElement.tagName.getText();
      if (tag === "Trans" || tag === "Plural" || tag === "Select") {
        return true;
      }
    }
    if (ts.isCallExpression(current) || ts.isNewExpression(current) || ts.isTaggedTemplateExpression(current)) {
      const name = callName(current);
      if (name && (TRANSLATION_CALLS.has(name) || IGNORED_CALLS.has(name))) {
        return true;
      }
    }
    if (ts.isImportDeclaration(current) || ts.isExportDeclaration(current) || ts.isModuleDeclaration(current)) {
      return true;
    }
    if (ts.isTypeNode(current) || ts.isTypeAliasDeclaration(current) || ts.isInterfaceDeclaration(current)) {
      return true;
    }
    if (ts.isJsxAttribute(current) && !isInsideJsx) {
      return !TEXT_ATTRIBUTES.has(current.name.getText());
    }
    if (ts.isPropertyAssignment(current) && ts.isIdentifier(current.name)) {
      const property = current.name.text;
      if (
        IGNORED_ATTRIBUTES.has(property) ||
        property === "queryKey" ||
        property === "headers" ||
        property === "message"
      ) {
        return property === "message" ? isMessageDescriptor(current.parent) : true;
      }
    }
    if (ts.isTemplateSpan(current) && ts.isTemplateExpression(current.parent)) {
      current = current.parent;
      continue;
    }
    current = current.parent;
  }
  return false;
}

const API_USER_FIELDS = new Set([
  "message",
  "detail",
  "title",
  "text",
  "label",
  "description",
  "hint",
  "subject",
  "reason",
  "note",
  "warning",
  "lines",
  "issues",
]);

const ZOD_MESSAGE_METHODS = new Set([
  "min",
  "max",
  "length",
  "regex",
  "refine",
  "superRefine",
  "email",
  "url",
  "startsWith",
  "endsWith",
  "includes",
  "uuid",
]);
const ISSUE_LISTS = new Set(["issues", "problems", "errors"]);

function nameOf(target: ts.Node): string | null {
  if (ts.isIdentifier(target)) {
    return target.text;
  }
  return ts.isPropertyAccessExpression(target) ? target.name.text : null;
}

function isCheckedArgument(literal: ts.Node): boolean {
  let node = literal;
  while (
    node.parent &&
    (ts.isParenthesizedExpression(node.parent) ||
      (ts.isConditionalExpression(node.parent) && node.parent.condition !== node))
  ) {
    node = node.parent;
  }
  const parent = node.parent;
  if (parent && ts.isArrayLiteralExpression(parent)) {
    let holder = parent.parent;
    while (ts.isPropertyAccessExpression(holder) || ts.isCallExpression(holder)) {
      holder = holder.parent;
    }
    return ts.isVariableDeclaration(holder) && ISSUE_LISTS.has(holder.name.getText());
  }
  if (!parent || !(ts.isCallExpression(parent) || ts.isNewExpression(parent))) {
    return false;
  }
  const isSecondArgument = parent.arguments?.[1] === node;
  if (ts.isNewExpression(parent)) {
    return callName(parent) === "ApiError" && isSecondArgument;
  }
  const name = callName(parent);
  if (name && ZOD_MESSAGE_METHODS.has(name) && isSecondArgument) {
    return true;
  }
  if (name !== "push" || !ts.isPropertyAccessExpression(parent.expression)) {
    return false;
  }
  const target = nameOf(parent.expression.expression);
  return target !== null && ISSUE_LISTS.has(target);
}

function isInsideInternalError(node: ts.Node): boolean {
  let current: ts.Node | undefined = node.parent;
  while (current) {
    if (ts.isNewExpression(current) && callName(current) === "StripeApiError") {
      return true;
    }
    current = current.parent;
  }
  return false;
}

function isUserFacingField(node: ts.Node): boolean {
  let current: ts.Node | undefined = node.parent;
  while (
    current &&
    (ts.isArrayLiteralExpression(current) ||
      ts.isParenthesizedExpression(current) ||
      ts.isConditionalExpression(current) ||
      ts.isBinaryExpression(current))
  ) {
    current = current.parent;
  }
  return (
    current !== undefined &&
    ts.isPropertyAssignment(current) &&
    ts.isIdentifier(current.name) &&
    API_USER_FIELDS.has(current.name.text)
  );
}

export function findUntranslatedApi(file: string, code: string): Problem[] {
  const source = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const problems: Problem[] = [];
  const visit = (node: ts.Node) => {
    const isText =
      ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateExpression(node);
    if (isText) {
      const text = ts.isTemplateExpression(node)
        ? [node.head.text, ...node.templateSpans.map((span) => span.literal.text)].join(" ")
        : node.text;
      const isFlagged =
        !isInsideInternalError(node) &&
        (isCheckedArgument(node) || (isUserFacingField(node) && !isInsideTranslation(node)));
      if (looksLikeText(text) && isFlagged) {
        const line = source.getLineAndCharacterOfPosition(node.getStart()).line + 1;
        problems.push({ file, line, text: text.trim().slice(0, 80) });
      }
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return problems;
}

export function findUntranslated(file: string, code: string): Problem[] {
  const kind = file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const source = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true, kind);
  const problems: Problem[] = [];
  const report = (node: ts.Node, text: string) => {
    const line = source.getLineAndCharacterOfPosition(node.getStart()).line + 1;
    const entry = { file, line, text: text.trim().slice(0, 80) };
    if (!problems.some((known) => known.file === file && known.line === line && known.text === entry.text)) {
      problems.push(entry);
    }
  };
  const visit = (node: ts.Node) => {
    if (ts.isJsxText(node)) {
      if (hasLetters(node.text) && !isInsideTranslation(node) && !ALLOWED_TEXT.has(node.text.trim())) {
        report(node, node.text);
      }
      return;
    }
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      if (looksLikeText(node.text) && !isInsideTranslation(node)) {
        report(node, node.text);
      }
      return;
    }
    if (ts.isTemplateExpression(node)) {
      const text = [node.head.text, ...node.templateSpans.map((span) => span.literal.text)].join("");
      if (looksLikeText(text) && !isInsideTranslation(node)) {
        report(node, node.getText(source));
      }
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return problems;
}

if (import.meta.main) {
  const roots = process.argv.slice(2).filter((argument) => !argument.startsWith("--"));
  const isReport = process.argv.includes("--report");
  const find = process.argv.includes("--api") ? findUntranslatedApi : findUntranslated;
  const files = roots
    .flatMap((root) => listFiles(process.cwd(), root))
    .filter((file) => /\.tsx?$/.test(file))
    .filter((file) => !SKIPPED_PATHS.some((pattern) => pattern.test(file)));
  if (files.length === 0) {
    console.error(`check-untranslated: no files found under ${roots.join(", ")}`);
    process.exit(1);
  }
  const problems = files.flatMap((file) => find(file, readFileSync(file, "utf8")));
  if (problems.length === 0) {
    console.log("check-untranslated: every visible text goes through the catalog");
  } else {
    console.error(`check-untranslated: ${problems.length} plain texts outside Trans, t, msg or defineMessage:`);
    console.error(problems.map(({ file, line, text }) => `${file}:${line}: ${text}`).join("\n"));
    if (!isReport) {
      process.exit(1);
    }
  }
}
