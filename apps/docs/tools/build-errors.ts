import { CLI_ERRORS } from "@marquekey/contracts/cliErrors";
import { SDK_ERRORS } from "@marquekey/contracts/sdkErrors";
import { ERRORS } from "@marquekey/platform/errors";

export const API_ERRORS_PAGE = "errors/api-errors";
export const SDK_ERRORS_PAGE = "errors/sdk-errors";
export const CLI_ERRORS_PAGE = "errors/cli-errors";

export const ERROR_PAGE_PREFIX = "errors/";
const DESCRIPTION_LIMIT = 159;
const MARKDOWN_SPECIAL = /[\\|<>]/g;

function cell(text: string): string {
  return text.replace(MARKDOWN_SPECIAL, (character) => `\\${character}`);
}

export function errorPageSlug(code: string): string {
  return `${ERROR_PAGE_PREFIX}${code.replaceAll(".", "_")}`;
}

function codeLink(code: string): string {
  return `[\`${code}\`](/${errorPageSlug(code)})`;
}

function page(title: string, description: string, intro: string, header: string[], rows: string[][]): string {
  return [
    "---",
    `title: ${title}`,
    `description: ${description}`,
    "---",
    "",
    intro,
    "",
    `| ${header.join(" | ")} |`,
    `|${header.map(() => "---").join("|")}|`,
    ...rows.map((row) => `| ${row.join(" | ")} |`),
    "",
  ].join("\n");
}

export function apiErrorsPage(): string {
  const rows = Object.entries(ERRORS)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([code, entry]) => [
      codeLink(code),
      String(entry.status),
      cell(entry.message.message),
      cell(entry.nextStep.message),
    ]);
  return page(
    "API error codes",
    "Every code the API answers in the problem format, with its HTTP status and the next step.",
    "This page is generated from the error catalog of this release. Every error response carries `code`, `message`, `docUrl` and `nextStep`.",
    ["Code", "Status", "What happened", "Next step"],
    rows,
  );
}

export function sdkErrorsPage(): string {
  const rows = [...SDK_ERRORS]
    .sort((a, b) => a.code.localeCompare(b.code))
    .map((entry) => [
      codeLink(entry.code),
      entry.severity,
      cell(entry.message),
      cell(entry.nextStep),
      entry.endUserMessage ? "Yes" : "No",
    ]);
  return page(
    "SDK error codes",
    "Every code the SDKs report to your app, with its severity, the next step and whether your customers see it.",
    "This page is generated from the SDK error catalog of this release. The placeholders in braces are filled in by the SDK.",
    ["Code", "Severity", "What happened", "Next step", "Shown to end users"],
    rows,
  );
}

export function cliErrorsPage(): string {
  const rows = [...CLI_ERRORS]
    .sort((a, b) => a.code.localeCompare(b.code))
    .map((entry) => [codeLink(entry.code), String(entry.exitCode), cell(entry.message), cell(entry.nextStep)]);
  return page(
    "CLI error codes",
    "Every code the marquekey CLI reports, with its exit code and the next step.",
    "This page is generated from the CLI error catalog of this release. See [Scripting and CI](/cli/scripting-and-ci) for how to use exit codes in scripts.",
    ["Code", "Exit code", "What happened", "Next step"],
    rows,
  );
}

interface CodeFacts {
  api?: { status: number; message: string; nextStep: string };
  sdk?: { severity: string; message: string; nextStep: string; endUserMessage: boolean };
  cli?: { exitCode: number; message: string; nextStep: string };
}

function factsByCode(): Map<string, CodeFacts> {
  const facts = new Map<string, CodeFacts>();
  const of = (code: string) => {
    const found = facts.get(code) ?? {};
    facts.set(code, found);
    return found;
  };
  for (const [code, entry] of Object.entries(ERRORS)) {
    of(code).api = { status: entry.status, message: entry.message.message, nextStep: entry.nextStep.message };
  }
  for (const entry of SDK_ERRORS) {
    of(entry.code).sdk = entry;
  }
  for (const entry of CLI_ERRORS) {
    of(entry.code).cli = entry;
  }
  return facts;
}

function inline(text: string): string {
  return text.replace(/[\\<>]/g, (character) => `\\${character}`);
}

const CODE_NOTES: Record<string, string> = {
  invalid_config: [
    "## Cause: runtime_without_mldsa",
    "",
    "Licenses are signed with ML-DSA-65 and Ed25519 together, so the runtime has to verify ML-DSA-65. When it cannot, the SDK stops at load with this code and the cause `runtime_without_mldsa`. It is never reported as a network error, and a license that is already stored is left as it is.",
    "",
    "Next step: use Node 24.7 or newer, Bun 1.4.5 or newer, Deno 2.9.9 or newer, Go 1.27 or newer without `GOFIPS140=v1.0.0`, or Python with `cryptography` 48 or newer. The Node of a Linux distribution that links an OpenSSL older than 3.5 also lacks it: use the official Node. See [Post-quantum cryptography](/security/post-quantum) for what is covered and why.",
  ].join("\n"),
};

function codePage(code: string, facts: CodeFacts): string {
  const first = facts.sdk ?? facts.api ?? facts.cli;
  const message = first?.message ?? code;
  const description = `${message}. ${first?.nextStep ?? ""}`.trim();
  const where: string[] = [];
  const sections: string[] = [];
  if (facts.api) {
    where.push(`- The API answers it with HTTP status ${facts.api.status}.`);
    sections.push(`## In the API\n\n${inline(facts.api.message)}.\n\nNext step: ${inline(facts.api.nextStep)}.`);
  }
  if (facts.sdk) {
    where.push(
      `- The SDKs report it with severity \`${facts.sdk.severity}\`. ${
        facts.sdk.endUserMessage ? "Your customers see a translated message." : "Your customers do not see it."
      }`,
    );
    sections.push(`## In the SDKs\n\n${inline(facts.sdk.message)}.\n\nNext step: ${inline(facts.sdk.nextStep)}.`);
  }
  if (facts.cli) {
    where.push(`- The CLI exits with code ${facts.cli.exitCode}.`);
    sections.push(`## In the CLI\n\n${inline(facts.cli.message)}.\n\nNext step: ${inline(facts.cli.nextStep)}.`);
  }
  return [
    "---",
    `title: ${code}`,
    `description: ${description.replaceAll("\n", " ").slice(0, DESCRIPTION_LIMIT)}`,
    "---",
    "",
    "## Where it appears",
    "",
    ...where,
    "",
    ...sections.flatMap((section) => [section, ""]),
    ...(CODE_NOTES[code] === undefined ? [] : [CODE_NOTES[code], ""]),
    "## Related",
    "",
    "- [Errors overview](/errors/overview)",
    "",
  ].join("\n");
}

export function errorCodePages(): Map<string, string> {
  return new Map(
    [...factsByCode()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([code, facts]) => [errorPageSlug(code), codePage(code, facts)]),
  );
}
