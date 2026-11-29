import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  compareVersions,
  PREVIOUS_PRIORITIES_LIMIT,
  type PreviousPriorities,
  RELEASE_CHANNEL,
  type ReleaseManifest,
  type ReleasePriority,
  releaseManifestSchema,
  releasePrioritySchema,
} from "@marquekey/contracts/release-manifest";
import { MIGRATION_FAILURE_PREFIX } from "@marquekey/db/migrate";
import { postgresMajorOf, type Release, renderInstaller, SIGNER_ISSUER, signerIdentity } from "@marquekey/installer";
import { INSTANCE_UPDATE_MESSAGE_LIMIT } from "@marquekey/platform/instance-updates/instance-updates.codes";
import { SETTINGS } from "@marquekey/platform/settings";

export const MINIMUM_VERSION = "0.0.0";

const TEMPLATE_URL = new URL("./marquekey.install.sh", import.meta.url);
const IMAGES_URL = new URL("./images.json", import.meta.url);
const UNITS_URL = new URL("./units/", import.meta.url);
const UNITS_MARKER = "  # @units\n";
const UNIT_END = "MARQUEKEY_UNIT";
const CONSTANTS_MARKER = "# @constants\n";

export function installerConstants(): string {
  const timeout = SETTINGS["updates.startTimeoutSeconds"];
  return [
    `MESSAGE_MAX_LENGTH=${INSTANCE_UPDATE_MESSAGE_LIMIT}`,
    `MIGRATION_FAILURE_PREFIX='${MIGRATION_FAILURE_PREFIX}'`,
    `START_TIMEOUT_DEFAULT=${timeout.default}`,
    `START_TIMEOUT_MIN=${timeout.schema.minValue}`,
    `START_TIMEOUT_MAX=${timeout.schema.maxValue}`,
    "",
  ].join("\n");
}
const USAGE = [
  "usage: bun tools/install/install.render.ts --print-identity --repository <owner/name> [--tag vX.Y.Z]",
  "   or: bun tools/install/install.render.ts --version X.Y.Z --server-image <image@sha256:...> --repository <owner/name>",
  "         --installer-url <https url> [--updates-url <https url>] [--priority standard|security|urgent] [--notes <text>]",
  "         [--previous-manifest <file>] [--released-at <ISO date>] [--out <dir>] [--dry-run]",
].join("\n");

export async function readUnits(): Promise<Record<string, string>> {
  const names = (await readdir(UNITS_URL)).sort();
  return Object.fromEntries(
    await Promise.all(names.map(async (name) => [name, await readFile(new URL(name, UNITS_URL), "utf8")] as const)),
  );
}

export async function readInstallerTemplate(): Promise<string> {
  const template = await readFile(TEMPLATE_URL, "utf8");
  const units = Object.entries(await readUnits())
    .map(([name, content]) => {
      if (content.includes(UNIT_END) || !/^[a-z-]+\.(service|path|timer)$/.test(name)) {
        throw new Error(`the unit ${name} cannot be embedded in the installer`);
      }
      return `  write_unit ${name} <<'${UNIT_END}'\n${content.trimEnd()}\n${UNIT_END}\n`;
    })
    .join("");
  if (!template.includes(UNITS_MARKER) || !template.includes(CONSTANTS_MARKER)) {
    throw new Error("the installer template needs the # @units and # @constants lines");
  }
  return template.replace(UNITS_MARKER, () => units).replace(CONSTANTS_MARKER, installerConstants);
}

export async function pinnedImages(): Promise<Omit<Release["images"], "server">> {
  return JSON.parse(await readFile(IMAGES_URL, "utf8"));
}

export interface RenderInput {
  version: string;
  serverImage: string;
  repository: string;
  installerUrl: string;
  updatesUrl?: string;
  minimumVersion?: string;
}

export async function renderRelease(input: RenderInput): Promise<string> {
  const { serverImage, updatesUrl = "", minimumVersion = MINIMUM_VERSION, ...release } = input;
  return renderInstaller(await readInstallerTemplate(), {
    ...release,
    minimumVersion,
    updatesUrl,
    images: { server: serverImage, ...(await pinnedImages()) },
  });
}

export function inheritedPriorities(previous: ReleaseManifest | null, version: string): PreviousPriorities {
  if (!previous) {
    return {};
  }
  const priorities: PreviousPriorities = { ...previous.previousPriorities };
  if (previous.priority !== "standard") {
    priorities[previous.version] = previous.priority;
  }
  const newest = Object.entries(priorities)
    .filter(([earlier]) => compareVersions(earlier, version) < 0)
    .sort(([left], [right]) => compareVersions(right, left))
    .slice(0, PREVIOUS_PRIORITIES_LIMIT);
  return Object.fromEntries(newest);
}

export type ReleaseKind = "first" | "newer" | "rerun" | "backport";

export function releaseKind(previous: ReleaseManifest | null, version: string): ReleaseKind {
  if (!previous) {
    return "first";
  }
  const order = compareVersions(version, previous.version);
  if (order > 0) {
    return "newer";
  }
  return order === 0 ? "rerun" : "backport";
}

export interface ReleaseFilesInput extends RenderInput {
  priority: ReleasePriority;
  notes: string;
  previous: ReleaseManifest | null;
  releasedAt: Date;
}

export async function renderReleaseFiles(input: ReleaseFilesInput): Promise<Record<string, string>> {
  const { priority, notes, previous, releasedAt, ...render } = input;
  const script = await renderRelease(render);
  const files: Record<string, string> = { [`${input.version}/install.sh`]: script, "install.sh": script };
  if (releaseKind(previous, input.version) === "backport") {
    return files;
  }
  const manifest = releaseManifestSchema.parse({
    schema: 1,
    version: input.version,
    channel: RELEASE_CHANNEL,
    minimumVersion: input.minimumVersion ?? MINIMUM_VERSION,
    releasedAt: releasedAt.toISOString().replace(/\.\d{3}Z$/, "Z"),
    notes,
    priority,
    previousPriorities: inheritedPriorities(previous, input.version),
    postgresMajor: postgresMajorOf((await pinnedImages()).postgres),
  });
  return { "release-manifest.json": `${JSON.stringify(manifest, null, 2)}\n`, ...files };
}

function usage(): never {
  console.error(USAGE);
  process.exit(2);
}

if (import.meta.main) {
  const { values } = parseArgs({
    options: {
      version: { type: "string" },
      "server-image": { type: "string" },
      repository: { type: "string" },
      "installer-url": { type: "string" },
      "updates-url": { type: "string", default: "" },
      priority: { type: "string", default: "standard" },
      notes: { type: "string", default: "" },
      "previous-manifest": { type: "string" },
      "released-at": { type: "string" },
      out: { type: "string", default: "dist" },
      "dry-run": { type: "boolean", default: false },
      "print-identity": { type: "boolean", default: false },
      tag: { type: "string" },
    },
  });
  if (values["print-identity"]) {
    if (!values.repository) {
      usage();
    }
    console.log(`IDENTITY=${signerIdentity(values.repository, values.tag)}`);
    console.log(`ISSUER=${SIGNER_ISSUER}`);
    process.exit(0);
  }
  const priority = releasePrioritySchema.safeParse(values.priority);
  const releasedAt = values["released-at"] ? new Date(values["released-at"]) : new Date();
  const { version, repository } = values;
  const serverImage = values["server-image"];
  const installerUrl = values["installer-url"];
  if (!version || !serverImage || !repository || !installerUrl || !priority.success) {
    usage();
  }
  if (Number.isNaN(releasedAt.getTime())) {
    usage();
  }
  const previousPath = values["previous-manifest"];
  const previous = previousPath ? releaseManifestSchema.parse(JSON.parse(await readFile(previousPath, "utf8"))) : null;
  const files = await renderReleaseFiles({
    version,
    serverImage,
    repository,
    installerUrl,
    updatesUrl: values["updates-url"],
    priority: priority.data,
    notes: values.notes,
    previous,
    releasedAt,
  });
  console.log(`release: ${releaseKind(previous, version)}`);
  for (const [path, content] of Object.entries(files)) {
    const target = resolve(join(values.out, path));
    if (!values["dry-run"]) {
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, content, { mode: path.endsWith(".sh") ? 0o755 : 0o644 });
    }
    console.log(target);
  }
}
