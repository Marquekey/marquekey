const FENCE = /^```(\S+)([^\n]*)\n([\s\S]*?)^```[ \t]*$/gm;
const FILE_META = /^file=(.+)$/;
const SAFE_PATH = /^[A-Za-z0-9_.-]+(\/[A-Za-z0-9_.-]+)*$/;

export const LANGUAGES = ["ts", "tsx", "go"] as const;
export type SnippetLanguage = (typeof LANGUAGES)[number];

export interface Snippet {
  slug: string;
  language: SnippetLanguage;
  file: string | null;
  hidden: boolean;
  code: string;
  line: number;
}

export interface PageSnippets {
  slug: string;
  language: Runtime;
  files: Map<string, string>;
  entry: string;
}

function isLanguage(value: string): value is SnippetLanguage {
  return (LANGUAGES as readonly string[]).includes(value);
}

export function extractSnippets(slug: string, source: string): Snippet[] {
  const snippets: Snippet[] = [];
  for (const match of source.matchAll(FENCE)) {
    const [, language = "", meta = "", code = ""] = match;
    const tokens = meta.split(/\s+/).filter((token) => token !== "");
    if (!tokens.includes("test")) {
      continue;
    }
    if (!isLanguage(language)) {
      throw new Error(`${slug}: a test block must be ts, tsx or go, not ${language}`);
    }
    const fileToken = tokens.map((token) => FILE_META.exec(token)?.[1]).find((value) => value !== undefined);
    if (
      fileToken !== undefined &&
      (!SAFE_PATH.test(fileToken) || fileToken.split("/").some((part) => /^\.+$/.test(part)))
    ) {
      throw new Error(`${slug}: ${fileToken} is not a valid file for a test block`);
    }
    snippets.push({
      slug,
      language,
      file: fileToken ?? null,
      hidden: tokens.includes("hidden"),
      code,
      line: source.slice(0, match.index).split("\n").length,
    });
  }
  return snippets;
}

export type Runtime = "ts" | "go";

function runtimeOf(language: SnippetLanguage): Runtime {
  return language === "go" ? "go" : "ts";
}

export function groupSnippets(snippets: Snippet[]): PageSnippets[] {
  const pages = new Map<string, PageSnippets>();
  for (const snippet of snippets) {
    const runtime = runtimeOf(snippet.language);
    const key = `${snippet.slug}\u0000${runtime}`;
    const page = pages.get(key) ?? {
      slug: snippet.slug,
      language: runtime,
      files: new Map(),
      entry: runtime === "go" ? "main.go" : "main.ts",
    };
    pages.set(key, page);
    if (snippet.language === "tsx" && snippet.file === null) {
      page.entry = "main.tsx";
    }
  }
  for (const snippet of snippets) {
    const page = pages.get(`${snippet.slug}\u0000${runtimeOf(snippet.language)}`);
    if (page === undefined) {
      continue;
    }
    const name = snippet.file ?? page.entry;
    const previous = page.files.get(name);
    if (previous !== undefined && page.language === "go") {
      throw new Error(`${snippet.slug}: two go test blocks write ${name}; name one with file=`);
    }
    page.files.set(name, previous === undefined ? snippet.code : `${previous}\n${snippet.code}`);
  }
  return [...pages.values()];
}
