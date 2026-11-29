import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { formatter } from "@lingui/format-po";
import { compileMessageOrThrow } from "@lingui/message-utils/compileMessage";
import { LOCALE_CODES, SOURCE_LOCALE } from "./i18n.locales.ts";

export interface CatalogProblem {
  file: string;
  id?: string;
  problem: string;
}

const po = formatter({ lineNumbers: false });

type Token = string | readonly unknown[];

function collectPlaceholders(compiled: unknown, into: Set<string>) {
  if (typeof compiled === "string") {
    return;
  }
  for (const token of compiled as Token[]) {
    if (typeof token === "string") {
      continue;
    }
    const [name, , format] = token as [string, string?, unknown?];
    into.add(name);
    if (format && typeof format === "object") {
      for (const branch of Object.values(format as Record<string, unknown>)) {
        if (Array.isArray(branch)) {
          collectPlaceholders(branch, into);
        }
      }
    }
  }
}

export function placeholdersOf(message: string): Set<string> {
  const placeholders = new Set<string>();
  collectPlaceholders(compileMessageOrThrow(message), placeholders);
  return placeholders;
}

const PORTUGUESE =
  /[ãõç]|\b(?:Sim|Não|você|vocês|acima|ainda|isso|esse|essa|deste|desta|vão|escolha|baixe|crie|escreva|assinar|deixar)\b/i;
const VOSEO_WORDS = /(?<![\p{L}])(?:cancelal[aeo]s?|reducilos?|acá|de a uno|de a una)(?![\p{L}])/iu;
const ACCENTED_ENDING = /\b([\p{L}]+[áéí])(?![\p{L}])/giu;
const ACCENTED_ENDING_ALLOWED = new Set([
  "está",
  "será",
  "podrá",
  "habrá",
  "tendrá",
  "aquí",
  "así",
  "allí",
  "ahí",
  "qué",
  "esté",
  "sí",
  "sé",
  "caché",
  "quizá",
]);
const FUTURE_ENDING = /(?:ar|er|ir|ndr|ldr|odr|abr|uerr)á$/;
const CLAUSE_START =
  /(?:^|[.,;:!?¡¿()"«»“”‘’{}<>\n]|(?<![\p{L}])(?:y|e|o|u|ni|pero|luego|después|ahora|primero|también)\s)\s*$/iu;

function voseoImperative(translation: string): string | undefined {
  for (const match of translation.matchAll(ACCENTED_ENDING)) {
    const found = (match[1] ?? "").toLowerCase();
    if (ACCENTED_ENDING_ALLOWED.has(found) || FUTURE_ENDING.test(found)) {
      continue;
    }
    if (CLAUSE_START.test(translation.slice(0, match.index))) {
      return found;
    }
  }
  return undefined;
}

export function spanishLanguageProblem(translation: string): string | undefined {
  const portuguese = PORTUGUESE.exec(translation);
  if (portuguese) {
    return `Spanish translation contains Portuguese ("${portuguese[0]}")`;
  }
  const word = VOSEO_WORDS.exec(translation);
  if (word) {
    return `Spanish translation uses voseo or a regionalism ("${word[0]}"); use neutral tuteo`;
  }
  const imperative = voseoImperative(translation);
  return imperative === undefined
    ? undefined
    : `Spanish translation looks like a voseo imperative ("${imperative}"); use neutral tuteo`;
}

interface TermRule {
  source: RegExp;
  skipSource?: RegExp;
  forbidden: Partial<Record<string, RegExp>>;
  problem: string;
}

const TERM_RULES: readonly TermRule[] = [
  {
    source: /\btrials?\b/i,
    skipSource: /\btest\b/i,
    forbidden: { es: /prueba/i, "pt-BR": /\bteste/i },
    problem: 'trial stays "trial" in translations; "prueba" and "teste" are only for test',
  },
  {
    source: /\b(?:test|live) mode\b|\btest and live\b/i,
    forbidden: {
      es: /modo(?:s)? (?:de )?(?:prueba|producción)|\b[Tt]est mode\b|[Mm]odo(?:s)? (?:Test|Live)\b/,
      "pt-BR": /modo(?:s)? (?:de )?(?:teste|produção)|\b[Tt]est mode\b|[Mm]odo(?:s)? (?:Test|Live)\b/,
    },
    problem: 'test and live mode are "modo test" and "modo live" in prose',
  },
  {
    source: /\bgrants?\b/i,
    forbidden: { es: /concesi[óo]n|permisos? por producto/i, "pt-BR": /concess[ãa]o|acessos por produto/i },
    problem: 'a grant is "grant" as a noun',
  },
  {
    source: /\bissuers?\b|\bAPI keys?\b|\bexchange tokens?\b/i,
    forbidden: {
      es: /\bemisor|clave de API|exchange de token/i,
      "pt-BR": /\bemissor|chave de API|token de troca/i,
    },
    problem: "issuer, API key and exchange token stay in English",
  },
  { source: /./, forbidden: { "pt-BR": /\be-mail/i }, problem: 'pt-BR writes "email", never "e-mail"' },
];

function termProblem(source: string, translation: string, locale: string): string | undefined {
  for (const rule of TERM_RULES) {
    const forbidden = rule.forbidden[locale];
    if (!forbidden || !rule.source.test(source) || rule.skipSource?.test(source)) {
      continue;
    }
    const found = forbidden.exec(translation);
    if (found) {
      return `${rule.problem} ("${found[0]}")`;
    }
  }
  return undefined;
}

function sameSet(a: Set<string>, b: Set<string>): boolean {
  return a.size === b.size && [...a].every((value) => b.has(value));
}

export function checkCatalog(file: string, content: string, locale: string): CatalogProblem[] {
  const problems: CatalogProblem[] = [];
  if (content.split("\n").some((line) => line.startsWith("#~"))) {
    problems.push({ file, problem: "has obsolete messages; run `lingui extract --clean` and remove them" });
  }
  const catalog = po.parse(content, { locale, sourceLocale: SOURCE_LOCALE, filename: file });
  for (const [id, entry] of Object.entries(catalog)) {
    const translation = entry.translation ?? "";
    if (translation === "" || entry.message === undefined) {
      continue;
    }
    if (locale === "es") {
      const language = spanishLanguageProblem(translation);
      if (language) {
        problems.push({ file, id, problem: language });
      }
    }
    const term = termProblem(entry.message, translation, locale);
    if (term) {
      problems.push({ file, id, problem: term });
    }
    let expected: Set<string>;
    try {
      expected = placeholdersOf(entry.message);
    } catch (error) {
      problems.push({ file, id, problem: `source message is not valid ICU: ${String(error)}` });
      continue;
    }
    let actual: Set<string>;
    try {
      actual = placeholdersOf(translation);
    } catch (error) {
      problems.push({ file, id, problem: `translation is not valid ICU: ${String(error)}` });
      continue;
    }
    if (!sameSet(expected, actual)) {
      problems.push({
        file,
        id,
        problem: `translation uses {${[...actual].join(", ")}} but the source message uses {${[...expected].join(", ")}}`,
      });
    }
  }
  return problems;
}

export function checkLocaleFolders(folders: readonly string[], codes: readonly string[]): CatalogProblem[] {
  const problems: CatalogProblem[] = [];
  for (const code of codes) {
    if (!folders.includes(code)) {
      problems.push({ file: `locales/${code}`, problem: `LOCALES lists ${code} but locales/${code} does not exist` });
    }
  }
  for (const folder of folders) {
    if (!codes.includes(folder)) {
      problems.push({
        file: `locales/${folder}`,
        problem: `locales/${folder} exists but LOCALES does not list ${folder}`,
      });
    }
  }
  return problems;
}

export async function checkLocalesDirectory(localesDir: string): Promise<CatalogProblem[]> {
  const entries = await readdir(localesDir, { withFileTypes: true });
  const folders = entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name);
  const problems = checkLocaleFolders(folders, LOCALE_CODES);
  for (const folder of folders) {
    const files = (await readdir(join(localesDir, folder))).filter((name) => name.endsWith(".po"));
    for (const name of files) {
      const file = join(localesDir, folder, name);
      problems.push(...checkCatalog(file, await readFile(file, "utf8"), folder));
    }
  }
  return problems;
}

const SAME_AS_PORTUGUESE_ALLOWED = new Set([
  "{0, plural, one {# byte} other {# bytes}}",
  "{0, plural, one {# event type} other {# event types}}",
  "{0, plural, one {# event} other {# events}}",
  "{0, plural, one {# feature} other {# features}}",
  "{0, plural, one {# grant} other {# grants}}",
  "{0, plural, one {# hour} other {# hours}}",
  "Public release requests per IP per minute",
]);

export async function checkSpanishCopiedFromPortugueseDirectory(localesDir: string): Promise<CatalogProblem[]> {
  const problems: CatalogProblem[] = [];
  const files = (await readdir(join(localesDir, "es"))).filter((name) => name.endsWith(".po"));
  for (const name of files) {
    const es = await po.parse(await readFile(join(localesDir, "es", name), "utf8"), {
      locale: "es",
      sourceLocale: SOURCE_LOCALE,
      filename: name,
    });
    const pt = await po.parse(await readFile(join(localesDir, "pt-BR", name), "utf8"), {
      locale: "pt-BR",
      sourceLocale: SOURCE_LOCALE,
      filename: name,
    });
    for (const [id, entry] of Object.entries(es)) {
      const translation = entry.translation ?? "";
      if (
        translation.length > 40 &&
        translation === pt[id]?.translation &&
        !SAME_AS_PORTUGUESE_ALLOWED.has(entry.message ?? "")
      ) {
        problems.push({ file: `es/${name}`, id, problem: "Spanish translation is identical to the pt-BR one" });
      }
    }
  }
  return problems;
}
