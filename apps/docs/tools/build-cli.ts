import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";

const MARKDOWN_SPECIAL = /[\\`*_[\]()<>|#!&~{}]/g;

const FlagSchema = z.object({
  name: z.string(),
  shorthand: z.string().optional(),
  type: z.string(),
  default: z.string(),
  description: z.string(),
});

const CommandSchema = z.object({
  path: z.string(),
  usage: z.string(),
  description: z.string(),
  flags: z.array(FlagSchema).default([]),
  requiresSession: z.boolean().default(false),
  operationId: z.string().optional(),
  output: z.string(),
});

export const CommandsSchema = z.object({
  result: z.object({ globalFlags: z.array(FlagSchema), commands: z.array(CommandSchema) }),
});

type Flag = z.infer<typeof FlagSchema>;

function escapeMarkdown(text: string): string {
  return text.replace(MARKDOWN_SPECIAL, (character) => `\\${character}`);
}

function flagRows(flags: Flag[]): string[] {
  return [
    "| Flag | Type | Default | What it does |",
    "|---|---|---|---|",
    ...flags.map((flag) => {
      const name = flag.shorthand ? `\`-${flag.shorthand}\`, \`--${flag.name}\`` : `\`--${flag.name}\``;
      const value = flag.default === "" || flag.default === "[]" ? "" : `\`${flag.default}\``;
      return `| ${name} | ${flag.type} | ${value} | ${escapeMarkdown(flag.description)} |`;
    }),
  ];
}

export function renderCliReference(document: unknown): string {
  const { globalFlags, commands } = CommandsSchema.parse(document).result;
  const curated = commands.filter((command) => !command.path.startsWith("api "));
  const generated = commands.filter((command) => command.path.startsWith("api "));
  const lines = [
    "---",
    "title: Command reference",
    "description: Every command of the marquekey CLI, with its flags and the form of its output, generated from the CLI of this release.",
    "---",
    "",
    'This page is generated from `marquekey commands --json` of the CLI of this release. The output form says what a command writes with `--json`: a `document` (one JSON object), `ndjson` (one JSON object per line, the last one with `"type": "result"`), `text` (plain text, JSON only with an explicit `--json`) or `raw` (the output of the remote process as it is). See [Scripting and CI](/cli/scripting-and-ci).',
    "",
    "## Global flags",
    "",
    "Every command takes them.",
    "",
    ...flagRows(globalFlags),
    "",
  ];
  for (const command of curated) {
    lines.push(
      `## ${command.path}`,
      "",
      escapeMarkdown(command.description),
      "",
      "```bash",
      `marquekey ${command.usage}`,
      "```",
      "",
    );
    lines.push(`Output: \`${command.output}\`.${command.requiresSession ? " Needs a signed-in profile." : ""}`, "");
    if (command.flags.length > 0) {
      lines.push(...flagRows(command.flags), "");
    }
  }
  lines.push(
    "## API commands",
    "",
    "One command per operation of the API, grouped by resource. All of them need a signed-in profile. See [API commands](/cli/api-commands) for how they take parameters and bodies, and the [API reference](/api/introduction) for each operation.",
    "",
  );
  const resources = [...new Set(generated.map((command) => command.path.split(" ")[1] ?? ""))].sort();
  for (const resource of resources) {
    lines.push(`### api ${resource}`, "");
    for (const command of generated.filter((candidate) => candidate.path.split(" ")[1] === resource)) {
      const description = command.description ? `: ${escapeMarkdown(command.description)}` : "";
      lines.push(`- \`${command.usage.replace(/ \[flags\]$/, "")}\`${description}`);
    }
    lines.push("");
  }
  return `${lines.join("\n").trimEnd()}\n`;
}

export function hasCliReference(repoRoot: string): boolean {
  return existsSync(join(repoRoot, "apps/cli/commands.json"));
}

export async function cliReferencePage(options: { repoRoot: string }): Promise<string> {
  return renderCliReference(JSON.parse(await readFile(join(options.repoRoot, "apps/cli/commands.json"), "utf8")));
}
