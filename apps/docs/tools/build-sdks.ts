import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { z } from "zod";

export const SDKS_PAGE = "sdks";
export const DELIST_AFTER_DAYS = 60;
const SDKS_DIR = "content/sdks";
const STATUS_FILE = "status.json";
const DAY_MS = 86_400_000;
const LINKABLE_HOSTS = ["github.com"];
const MARKDOWN_SPECIAL = /[\\|<>`[\]()*_!~]/g;
const SEMVER = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?$/;
const LANGUAGE = /^[a-z0-9+#.-]+$/;
const IMAGE_BY_DIGEST = /^[a-z0-9][a-z0-9./_-]*(:[A-Za-z0-9._-]+)?@sha256:[0-9a-f]{64}$/;
const OSI_LICENSES = [
  "Apache-2.0",
  "MIT",
  "BSD-2-Clause",
  "BSD-3-Clause",
  "ISC",
  "MPL-2.0",
  "LGPL-3.0-or-later",
  "LGPL-2.1-or-later",
  "GPL-3.0-or-later",
  "GPL-2.0-or-later",
  "AGPL-3.0-or-later",
  "EPL-2.0",
  "Zlib",
  "Unlicense",
];

export const OFFICIAL_IDS: readonly string[] = ["marquekey-ts", "marquekey-go", "python-marquekey"];

const dateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const commandSchema = z
  .array(z.string().refine((word) => word !== "--dev-root-command", "a command cannot carry --dev-root-command"))
  .min(1);

export const ManifestSchema = z
  .strictObject({
    id: z.string().regex(/^[a-z][a-z0-9-]{1,47}$/),
    name: z.string().min(1).max(80),
    language: z.string().min(1).max(32).regex(LANGUAGE),
    repository: z.url({ protocol: /^https$/ }),
    license: z.enum(OSI_LICENSES as [string, ...string[]]),
    maintainers: z.array(z.string().min(1)).min(1),
    version: z.string().min(1).max(40).regex(SEMVER),
    image: z.string().regex(IMAGE_BY_DIGEST).optional(),
    command: commandSchema.optional(),
    dev_root_command: commandSchema.optional(),
    scope: z.enum(["verify", "full"]),
    artifacts: z.boolean(),
    official: z.boolean().optional(),
    delisted_at: dateSchema.optional(),
  })
  .refine((manifest) => manifest.official !== true || OFFICIAL_IDS.includes(manifest.id), {
    message: "official is set by Marquekey: only the reference SDKs can carry it",
  })
  .refine(
    (manifest) =>
      manifest.official === true ||
      (manifest.image !== undefined && manifest.command !== undefined && manifest.dev_root_command !== undefined),
    {
      message: "a community SDK needs image (pinned by digest), command and dev_root_command",
    },
  );

export type SdkManifest = z.infer<typeof ManifestSchema>;

const EntryStatusSchema = z.strictObject({
  status: z.enum(["passing", "failing", "delisted"]),
  checkedAt: dateSchema,
  failingSince: dateSchema.optional(),
  delistedAt: dateSchema.optional(),
});

const StatusSchema = z.record(z.string(), EntryStatusSchema);

export type SdkStatus = z.infer<typeof EntryStatusSchema>;
export type StatusFile = z.infer<typeof StatusSchema>;

export const CATEGORIES = {
  verify: ["valid", "grace", "expired", "errors", "revocation", "composite"],
  full: ["valid", "grace", "expired", "errors", "revocation", "composite", "requests"],
} as const;

export const OFFICIAL_BUILDS: Readonly<
  Record<string, { context: string; command: readonly string[]; devRootCommand: readonly string[] }>
> = {
  "python-marquekey": {
    context: "packages/sdk-py",
    command: ["marquekey-conformance"],
    devRootCommand: ["marquekey-conformance-dev-root"],
  },
};

export interface PlanTarget {
  id: string;
  image: string;
  build?: string;
  command: readonly string[];
  devRootCommand: readonly string[];
  categories: string;
}

export function conformancePlan(manifests: readonly SdkManifest[]): PlanTarget[] {
  return manifests.flatMap((manifest): PlanTarget[] => {
    const categories = requiredCategories(manifest).join(",");
    const { image, command, dev_root_command: devRootCommand } = manifest;
    if (image !== undefined && command !== undefined && devRootCommand !== undefined) {
      return [{ id: manifest.id, image, command, devRootCommand, categories }];
    }
    const build = manifest.official === true ? OFFICIAL_BUILDS[manifest.id] : undefined;
    if (build === undefined) {
      return [];
    }
    const { context, ...commands } = build;
    return [
      {
        id: manifest.id,
        image: `marquekey-official/${manifest.id}:conformance`,
        build: context,
        ...commands,
        categories,
      },
    ];
  });
}

export function referenceIds(manifests: readonly SdkManifest[]): string[] {
  const planned = new Set(conformancePlan(manifests).map((target) => target.id));
  return manifests.filter((manifest) => manifest.official === true && !planned.has(manifest.id)).map(({ id }) => id);
}

export function requiredCategories(manifest: Pick<SdkManifest, "scope" | "artifacts">): string[] {
  return [...CATEGORIES[manifest.scope], ...(manifest.artifacts ? ["artifacts"] : [])];
}

function scalar(raw: string): string | boolean {
  const value = raw.trim();
  if (value === "true" || value === "false") {
    return value === "true";
  }
  const quoted = value.match(/^(["'])(.*)\1$/);
  return quoted ? (quoted[2] ?? "") : value;
}

function splitOutsideQuotes(text: string): string[] {
  const items: string[] = [];
  let quote = "";
  let start = 0;
  for (let index = 0; index < text.length; index++) {
    const character = text[index] ?? "";
    if (quote !== "") {
      quote = character === quote ? "" : quote;
    } else if (character === '"' || character === "'") {
      quote = character;
    } else if (character === ",") {
      items.push(text.slice(start, index));
      start = index + 1;
    }
  }
  return [...items, text.slice(start)];
}

function flowList(raw: string): string[] {
  const inner = raw.trim().slice(1, -1).trim();
  return inner === "" ? [] : splitOutsideQuotes(inner).map((item) => String(scalar(item)));
}

function withoutComment(line: string): string {
  let quote = "";
  for (let index = 0; index < line.length; index++) {
    const character = line[index] ?? "";
    if (quote !== "") {
      quote = character === quote ? "" : quote;
    } else if (character === '"' || character === "'") {
      quote = character;
    } else if (character === "#" && (index === 0 || /\s/.test(line[index - 1] ?? ""))) {
      return line.slice(0, index);
    }
  }
  return line;
}

export function parseManifestText(text: string): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const [number, rawLine] of text.split("\n").entries()) {
    const line = withoutComment(rawLine).trimEnd();
    if (line.trim() === "") {
      continue;
    }
    const match = line.match(/^([a-z_]+):\s*(.*)$/);
    if (!match) {
      throw new Error(`line ${number + 1} is not "key: value"`);
    }
    const [, key = "", value = ""] = match;
    if (Object.hasOwn(result, key)) {
      throw new Error(`line ${number + 1} repeats ${key}`);
    }
    result[key] = value.startsWith("[") && value.endsWith("]") ? flowList(value) : scalar(value);
  }
  return result;
}

export async function readManifests(docsDir: string): Promise<SdkManifest[]> {
  const dir = join(docsDir, SDKS_DIR);
  if (!existsSync(dir)) {
    return [];
  }
  const files = (await readdir(dir)).filter((name) => name.endsWith(".yaml")).sort();
  const manifests = await Promise.all(
    files.map(async (name) => {
      try {
        const manifest = ManifestSchema.parse(parseManifestText(await readFile(join(dir, name), "utf8")));
        if (`${manifest.id}.yaml` !== name) {
          throw new Error(`the id ${manifest.id} must match the file name`);
        }
        return manifest;
      } catch (error) {
        throw new Error(`${SDKS_DIR}/${name}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }),
  );
  return manifests;
}

export async function readStatus(docsDir: string): Promise<StatusFile> {
  const file = join(docsDir, SDKS_DIR, STATUS_FILE);
  return existsSync(file) ? StatusSchema.parse(JSON.parse(await readFile(file, "utf8"))) : {};
}

function daysBetween(from: string, to: string): number {
  return Math.floor((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS);
}

export function nextStatus(previous: SdkStatus | undefined, passed: boolean, today: string): SdkStatus {
  if (passed) {
    return { status: "passing", checkedAt: today };
  }
  const failingSince = previous?.failingSince ?? today;
  if (previous?.status === "delisted") {
    return { status: "delisted", checkedAt: today, failingSince, delistedAt: previous.delistedAt ?? today };
  }
  if (daysBetween(failingSince, today) >= DELIST_AFTER_DAYS) {
    return { status: "delisted", checkedAt: today, failingSince, delistedAt: today };
  }
  return { status: "failing", checkedAt: today, failingSince };
}

export function updateStatus(
  manifests: readonly SdkManifest[],
  previous: StatusFile,
  results: Readonly<Record<string, boolean>>,
  today: string,
): StatusFile {
  const next: StatusFile = {};
  for (const manifest of manifests) {
    const passed = results[manifest.id];
    const before = previous[manifest.id];
    if (passed === undefined) {
      if (before) {
        next[manifest.id] = before;
      }
      continue;
    }
    next[manifest.id] = nextStatus(before, passed, today);
  }
  return next;
}

export function isListed(manifest: SdkManifest, status: SdkStatus | undefined): boolean {
  return manifest.delisted_at === undefined && status?.status !== "delisted";
}

export function badgeSvg(label: string, status: "passing" | "failing"): string {
  const color = status === "passing" ? "#2e7d32" : "#c62828";
  const left = 8 + label.length * 7;
  const right = 8 + status.length * 7;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${left + right}" height="20" role="img" aria-label="${label}: ${status}"><rect width="${left}" height="20" fill="#555"/><rect x="${left}" width="${right}" height="20" fill="${color}"/><g fill="#fff" font-family="Verdana,sans-serif" font-size="11" text-anchor="middle"><text x="${left / 2}" y="14">${label}</text><text x="${left + right / 2}" y="14">${status}</text></g></svg>\n`;
}

function cell(text: string): string {
  return text.replace(MARKDOWN_SPECIAL, (character) => `\\${character}`);
}

function repositoryCell(manifest: SdkManifest): string {
  const url = new URL(manifest.repository);
  const href = url.href.replaceAll("(", "%28").replaceAll(")", "%29");
  return url.protocol === "https:" && LINKABLE_HOSTS.includes(url.hostname)
    ? `[${cell(manifest.name)}](${href})`
    : cell(manifest.name);
}

function statusCell(status: SdkStatus | undefined): string {
  if (!status) {
    return "pending";
  }
  return status.status;
}

export function sdksPage(manifests: readonly SdkManifest[], statuses: StatusFile): string {
  const listed = manifests
    .filter((manifest) => isListed(manifest, statuses[manifest.id]))
    .sort((a, b) => Number(b.official === true) - Number(a.official === true) || a.name.localeCompare(b.name));
  const rows = listed.map((manifest) => {
    const status = statuses[manifest.id];
    return [
      repositoryCell(manifest),
      cell(manifest.language),
      manifest.official ? "Official" : "Community",
      manifest.scope === "full" ? "Verify, activate and refresh" : "Verify",
      cell(manifest.version),
      statusCell(status),
      status ? status.checkedAt : "-",
    ];
  });
  return [
    "---",
    "title: SDKs",
    "description: The official and community SDKs that pass the Marquekey conformance vectors.",
    "---",
    "",
    "Every SDK listed here was checked against the published [conformance vectors](/format/vectors) before it was listed. The official SDKs come first.",
    "",
    "| SDK | Language | Kind | Scope | Version | Conformance | Last run |",
    "|---|---|---|---|---|---|---|",
    ...rows.map((row) => `| ${row.join(" | ")} |`),
    "",
    "## Scope",
    "",
    "- **Verify** passes the categories `valid`, `grace`, `expired`, `errors`, `revocation` and `composite` (plus `artifacts` when the SDK verifies artifact manifests).",
    "- **Verify, activate and refresh** also passes `requests`.",
    "",
    "## Add yours",
    "",
    "Write a verifier from the [format specification](/format/spec), check it with `marquekey conformance` (see the [conformance guide](/format/conformance)) and open a pull request that adds `apps/docs/content/sdks/<id>.yaml`:",
    "",
    "```yaml",
    "id: python-acme",
    "name: marquekey-verify (Python)",
    "language: python",
    "repository: https://github.com/acme/marquekey-verify",
    "license: MIT",
    "maintainers: [acme]",
    "version: 1.3.0",
    "image: ghcr.io/acme/marquekey-verify-conformance@sha256:<digest>",
    'command: ["marquekey-verify-conformance"]',
    'dev_root_command: ["marquekey-verify-conformance", "--dev-root"]',
    "scope: verify",
    "artifacts: false",
    "```",
    "",
    "The image is pinned by digest. It receives the vectors on standard input and answers on standard output, and it runs without network access. `dev_root_command` starts the same image with the build that accepts the development root, which the dev-root vectors need. The SDK must use an OSI approved license.",
    "",
  ].join("\n");
}

export async function sdksPageSource(docsDir: string): Promise<string> {
  return sdksPage(await readManifests(docsDir), await readStatus(docsDir));
}

async function writeStatus(docsDir: string, results: Record<string, boolean>, today: string, badges: string) {
  const manifests = await readManifests(docsDir);
  const next = updateStatus(manifests, await readStatus(docsDir), results, today);
  await writeFile(join(docsDir, SDKS_DIR, STATUS_FILE), `${JSON.stringify(next, null, 2)}\n`);
  await mkdir(badges, { recursive: true });
  for (const manifest of manifests) {
    const status = next[manifest.id]?.status;
    if (status === "passing" || status === "failing") {
      await writeFile(join(badges, `${manifest.id}.svg`), badgeSvg(`marquekey ${manifest.scope}`, status));
    }
  }
}

if (import.meta.main) {
  const docsDir = fileURLToPath(new URL("..", import.meta.url));
  const { values } = parseArgs({
    options: {
      results: { type: "string" },
      today: { type: "string" },
      badges: { type: "string", default: join(docsDir, "dist-badges") },
      plan: { type: "boolean", default: false },
      reference: { type: "boolean", default: false },
    },
  });
  const manifests = await readManifests(docsDir);
  if (values.plan) {
    console.log(JSON.stringify(conformancePlan(manifests)));
  } else if (values.reference) {
    console.log(referenceIds(manifests).join("\n"));
  } else if (values.results !== undefined) {
    const results = z.record(z.string(), z.boolean()).parse(JSON.parse(await readFile(values.results, "utf8")));
    await writeStatus(docsDir, results, values.today ?? new Date().toISOString().slice(0, 10), values.badges);
  } else {
    console.log(`build-sdks: ${manifests.length} manifests are valid`);
  }
}
