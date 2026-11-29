import {
  RELEASE_REPOSITORY_PATTERN,
  RELEASE_VERSION_PATTERN,
  SIGNER_ISSUER,
  signerIdentity,
  UPDATES_URL_PATTERN,
} from "@marquekey/contracts/release-manifest";
import { z } from "zod";

const RELEASE_MARKER = "# @release\n";
const BODY_END = "__MARQUEKEY_INSTALLER_BODY__";

const pinnedImage = z
  .string()
  .regex(/^[a-z0-9][a-z0-9._/:-]*@sha256:[0-9a-f]{64}$/, "must be an image reference pinned by digest");

const postgresImage = pinnedImage.regex(/\/postgres:[0-9]+[.-]/, "must name the major version of Postgres in its tag");

export const ReleaseSchema = z
  .object({
    version: z.string().regex(RELEASE_VERSION_PATTERN, "must be X.Y.Z"),
    minimumVersion: z.string().regex(RELEASE_VERSION_PATTERN, "must be X.Y.Z"),
    repository: z.string().regex(RELEASE_REPOSITORY_PATTERN, "must be owner/name"),
    installerUrl: z
      .url({ protocol: /^https$/ })
      .regex(/^[A-Za-z0-9:/._-]+$/)
      .regex(/^https:\/\/[^/]+(\/[A-Za-z0-9._-]+)*\/install\.sh$/, "must be the URL of install.sh, with a path"),
    updatesUrl: z.union([
      z.literal(""),
      z.url({ protocol: /^https$/ }).regex(UPDATES_URL_PATTERN, "must be an https URL without a trailing /"),
    ]),
    images: z
      .object({
        server: pinnedImage,
        postgres: postgresImage,
        caddy: pinnedImage,
        cosign: pinnedImage,
      })
      .strict(),
  })
  .strict();

export type Release = z.infer<typeof ReleaseSchema>;

export { SIGNER_ISSUER, signerIdentity };

export function postgresMajorOf(image: string): number {
  return Number(/\/postgres:([0-9]+)/.exec(image)?.[1]);
}

function quote(value: string): string {
  if (value.includes("'")) {
    throw new Error("a release value cannot hold a single quote");
  }
  return `'${value}'`;
}

export function renderBody(template: string, input: unknown): string {
  const release = ReleaseSchema.parse(input);
  if (!template.includes(RELEASE_MARKER) || template.includes(BODY_END)) {
    throw new Error("the installer template needs exactly one # @release line and cannot hold the body marker");
  }
  const values = [
    `VERSION=${quote(release.version)}`,
    `MINIMUM_VERSION=${quote(release.minimumVersion)}`,
    `POSTGRES_MAJOR=${quote(String(postgresMajorOf(release.images.postgres)))}`,
    `SERVER_IMAGE=${quote(release.images.server)}`,
    `POSTGRES_IMAGE=${quote(release.images.postgres)}`,
    `CADDY_IMAGE=${quote(release.images.caddy)}`,
    `COSIGN_IMAGE=${quote(release.images.cosign)}`,
    `RELEASE_REPOSITORY=${quote(release.repository)}`,
    `SIGNER_IDENTITY=${quote(signerIdentity(release.repository))}`,
    `SIGNER_TAG_PREFIX=${quote(signerIdentity(release.repository, "v"))}`,
    `SIGNER_ISSUER=${quote(SIGNER_ISSUER)}`,
    `INSTALLER_URL=${quote(release.installerUrl)}`,
    `UPDATES_URL=${quote(release.updatesUrl)}`,
  ].join("\n");
  return template.replace(RELEASE_MARKER, () => `${values}\n`);
}

export function renderInstaller(template: string, input: unknown): string {
  const body = renderBody(template, input);
  return [
    "#!/bin/sh",
    "set -eu",
    "umask 077",
    "body=$(mktemp)",
    `cat >"$body" <<'${BODY_END}'`,
    body.trimEnd(),
    BODY_END,
    'sh "$body" "$@" </dev/null || { code=$?; rm -f "$body"; exit "$code"; }',
    'rm -f "$body"',
    "",
  ].join("\n");
}
