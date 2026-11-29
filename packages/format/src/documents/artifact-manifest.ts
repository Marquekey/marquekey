import { z } from "zod";
import { ARTIFACT_SLUG, isInstallablePath, isRelativePath, RELEASE_ID, VERSION_MAX_BYTES } from "../grammar.ts";
import { FORMAT_LIMITS } from "../limits.ts";
import {
  documentModeSchema,
  hasUniqueEntries,
  idSchema,
  numericDateSchema,
  printableSchema,
  safeIntegerSchema,
  sha256HexSchema,
} from "./types.ts";

export const artifactSlugSchema = z.string().regex(ARTIFACT_SLUG);

export const releaseIdSchema = z.string().regex(RELEASE_ID);

export const installablePathSchema = z.string().refine((path) => isRelativePath(path) && isInstallablePath(path), {
  message: "Path must be relative, portable and at most 1024 bytes",
});

export const artifactFileSchema = z.object({
  path: installablePathSchema,
  size: safeIntegerSchema,
  sha256: sha256HexSchema,
});

export const artifactManifestClaimsSchema = z.object({
  iss: idSchema,
  aud: idSchema,
  mod: documentModeSchema,
  sub: releaseIdSchema,
  name: artifactSlugSchema,
  iat: numericDateSchema,
  nbf: numericDateSchema.optional(),
  exp: numericDateSchema,
  version: printableSchema(VERSION_MAX_BYTES).min(1),
  channel: artifactSlugSchema,
  pub: numericDateSchema,
  files: z
    .array(artifactFileSchema)
    .max(FORMAT_LIMITS.manifestFiles)
    .refine((files) => hasUniqueEntries(files.map((file) => file.path.toLowerCase())), {
      message: "File paths must be unique ignoring case",
    }),
});
export type ArtifactManifestClaims = z.infer<typeof artifactManifestClaimsSchema>;
