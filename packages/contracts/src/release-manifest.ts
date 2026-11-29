import { z } from "zod";

export const RELEASE_MANIFEST_MAX_BYTES = 65_536;
export const PREVIOUS_PRIORITIES_LIMIT = 100;
export const RELEASE_NOTES_MAX_LENGTH = 4000;
export const RELEASE_CHANNEL = "stable";
export const SIGNER_ISSUER = "https://token.actions.githubusercontent.com";

export const RELEASE_PRIORITIES = ["standard", "urgent", "security"] as const;
export type ReleasePriority = (typeof RELEASE_PRIORITIES)[number];

export const RELEASE_REPOSITORY_PATTERN = /^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/;
export const UPDATES_URL_PATTERN = /^https:\/\/[A-Za-z0-9.-]+(:[0-9]+)?(\/[A-Za-z0-9._-]+)*$/;

export const RELEASE_VERSION_PATTERN = /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/;
export const releaseVersionSchema = z.string().regex(RELEASE_VERSION_PATTERN);

export const releasePrioritySchema = z.enum(RELEASE_PRIORITIES);

export const previousPrioritiesSchema = z
  .record(releaseVersionSchema, z.enum(["security", "urgent"]))
  .refine((priorities) => Object.keys(priorities).length <= PREVIOUS_PRIORITIES_LIMIT, {
    message: `at most ${PREVIOUS_PRIORITIES_LIMIT} earlier priorities`,
  });
export type PreviousPriorities = z.infer<typeof previousPrioritiesSchema>;

export const releaseManifestSchema = z.object({
  schema: z.literal(1),
  version: releaseVersionSchema,
  channel: z.literal(RELEASE_CHANNEL),
  minimumVersion: releaseVersionSchema,
  releasedAt: z.iso.datetime({ offset: true }),
  notes: z.string().max(RELEASE_NOTES_MAX_LENGTH),
  priority: releasePrioritySchema.default("standard"),
  previousPriorities: previousPrioritiesSchema.default({}),
  postgresMajor: z.number().int().min(1).max(999),
});
export type ReleaseManifest = z.infer<typeof releaseManifestSchema>;

function splitVersion(version: string): [string, string | undefined] {
  const dash = version.indexOf("-");
  return dash === -1 ? [version, undefined] : [version.slice(0, dash), version.slice(dash + 1)];
}

function compareIdentifiers(left: string[], right: string[]): number {
  for (let index = 0; index < Math.max(left.length, right.length); index++) {
    const a = left[index];
    const b = right[index];
    if (a === undefined || b === undefined) {
      return a === undefined ? -1 : 1;
    }
    const isNumeric = [/^\d+$/.test(a), /^\d+$/.test(b)];
    if (isNumeric[0] && isNumeric[1] && Number(a) !== Number(b)) {
      return Math.sign(Number(a) - Number(b));
    }
    if (isNumeric[0] !== isNumeric[1]) {
      return isNumeric[0] ? -1 : 1;
    }
    if (!isNumeric[0] && a !== b) {
      return a < b ? -1 : 1;
    }
  }
  return 0;
}

export function compareVersions(left: string, right: string): number {
  const [leftBase, leftPrerelease] = splitVersion(left);
  const [rightBase, rightPrerelease] = splitVersion(right);
  const base = compareIdentifiers(leftBase.split("."), rightBase.split("."));
  if (base !== 0) {
    return base;
  }
  if (leftPrerelease === undefined || rightPrerelease === undefined) {
    return Number(leftPrerelease === undefined) - Number(rightPrerelease === undefined);
  }
  return compareIdentifiers(leftPrerelease.split("."), rightPrerelease.split("."));
}

export function effectivePriority(
  available: { version: string; priority: ReleasePriority; previousPriorities: PreviousPriorities },
  installed: string,
): ReleasePriority {
  const skipped = Object.entries(available.previousPriorities)
    .filter(([version]) => compareVersions(version, installed) > 0 && compareVersions(version, available.version) <= 0)
    .map(([, priority]) => priority);
  return [available.priority, ...skipped].reduce((highest, candidate) =>
    RELEASE_PRIORITIES.indexOf(candidate) > RELEASE_PRIORITIES.indexOf(highest) ? candidate : highest,
  );
}

export function signerIdentity(repository: string, tag?: string): string {
  if (tag !== undefined) {
    return `https://github.com/${repository}/.github/workflows/release.yml@refs/tags/${tag}`;
  }
  const escaped = repository.replaceAll(".", "\\.");
  return `^https://github\\.com/${escaped}/\\.github/workflows/release\\.yml@refs/tags/v[0-9]+\\.[0-9]+\\.[0-9]+$`;
}
