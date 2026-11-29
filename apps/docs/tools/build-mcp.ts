import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";

export const MCP_REFERENCE_PAGE = "mcp/reference";

const MARKDOWN_SPECIAL = /[\\`*_[\]()<>|#!&~{}]/g;

const PropertySchema = z.object({
  type: z.string().optional(),
  description: z.string().optional(),
  enum: z.array(z.string()).optional(),
});

const ToolSchema = z.object({
  name: z.string(),
  title: z.string(),
  description: z.string(),
  annotations: z.object({ readOnlyHint: z.boolean(), destructiveHint: z.boolean(), idempotentHint: z.boolean() }),
  inputSchema: z.object({
    properties: z.record(z.string(), PropertySchema).default({}),
    required: z.array(z.string()).default([]),
  }),
});

const McpSchema = z.object({
  result: z.object({
    mcp: z.object({
      tools: z.array(ToolSchema),
      codes: z.array(z.object({ code: z.string(), category: z.string().optional(), kind: z.string() })),
    }),
  }),
});

function escapeMarkdown(text: string): string {
  return text.replace(MARKDOWN_SPECIAL, (character) => `\\${character}`);
}

function effect(annotations: z.infer<typeof ToolSchema>["annotations"]): string {
  if (annotations.readOnlyHint) {
    return "Reads only.";
  }
  return annotations.destructiveHint
    ? "Writes after the user confirms; can delete or overwrite."
    : "Writes after the user confirms.";
}

export function renderMcpReference(document: unknown): string {
  const { tools, codes } = McpSchema.parse(document).result.mcp;
  const lines = [
    "---",
    "title: MCP reference",
    "description: Every tool of the marquekey MCP server with its parameters and error codes, generated from the CLI of this release.",
    "---",
    "",
    "This page is generated from `marquekey commands --json` of the CLI of this release. A tool that writes asks for a confirmation: in a form when the client supports elicitation, or with a preview that runs only when the tool is called again with its `confirmationId`. Irreversible writes and writes in live mode need the form; without it the user runs the CLI command. See [Confirmations](/mcp/confirmations).",
    "",
    "## Tools",
    "",
  ];
  for (const tool of tools) {
    lines.push(
      `### ${tool.name}`,
      "",
      `${escapeMarkdown(tool.title)}. ${effect(tool.annotations)}`,
      "",
      escapeMarkdown(tool.description),
      "",
    );
    const entries = Object.entries(tool.inputSchema.properties);
    if (entries.length > 0) {
      lines.push("| Parameter | Type | Required | What it does |", "|---|---|---|---|");
      for (const [name, property] of entries) {
        const type = property.enum ? property.enum.map((value) => `\`${value}\``).join(", ") : (property.type ?? "");
        const required = tool.inputSchema.required.includes(name) ? "yes" : "no";
        lines.push(`| \`${name}\` | ${type} | ${required} | ${escapeMarkdown(property.description ?? "")} |`);
      }
      lines.push("");
    }
  }
  lines.push("## Error codes", "", "| Code | Category | Kind |", "|---|---|---|");
  for (const code of codes) {
    lines.push(`| \`${code.code}\` | ${code.category ?? ""} | ${code.kind} |`);
  }
  return `${lines.join("\n")}\n`;
}

export async function mcpReferencePage(options: { repoRoot: string }): Promise<string> {
  return renderMcpReference(JSON.parse(await readFile(join(options.repoRoot, "apps/cli/commands.json"), "utf8")));
}
