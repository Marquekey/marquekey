import { z } from "zod";
import { nonNegativeSafeIntegerSchema, prefixedIdSchema, timestampSchema } from "../primitives.ts";
import { bundleSchema, sha256HexSchema } from "./common.ts";

const ARTIFACT_SELECTOR = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const RELATIVE_PATH = /^[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)*$/;
const ARTIFACT_SLUG = /^[a-z0-9][a-z0-9-]{0,39}$/;

const artifactSelectorSchema = z.string().regex(ARTIFACT_SELECTOR);
const artifactSlugSchema = z.string().regex(ARTIFACT_SLUG);

export const relativePathSchema = z
  .string()
  .regex(RELATIVE_PATH)
  .refine((path) => path.split("/").every((segment) => segment !== "." && segment !== ".."), {
    message: "Path segments cannot be . or ..",
  });

export const artifactsQuerySchema = z.object({
  channel: artifactSlugSchema.optional(),
  slug: artifactSlugSchema.optional(),
  platform: artifactSelectorSchema.optional(),
});
export type ArtifactsQuery = z.infer<typeof artifactsQuerySchema>;

export const artifactsLatestQuerySchema = artifactsQuerySchema.extend({ slug: artifactSlugSchema });
export type ArtifactsLatestQuery = z.infer<typeof artifactsLatestQuerySchema>;

export const artifactFileSchema = z.object({
  fileId: prefixedIdSchema("arf_"),
  path: relativePathSchema,
  platform: artifactSelectorSchema.optional(),
  size: nonNegativeSafeIntegerSchema,
  sha256: sha256HexSchema,
});
export type ArtifactFile = z.infer<typeof artifactFileSchema>;

export const artifactReleaseSchema = z.object({
  manifest: bundleSchema,
  files: z.array(artifactFileSchema),
});
export type ArtifactRelease = z.infer<typeof artifactReleaseSchema>;

export const artifactsResponseSchema = z.object({ data: z.array(artifactReleaseSchema) });
export type ArtifactsResponse = z.infer<typeof artifactsResponseSchema>;

export const artifactDownloadParamsSchema = z.object({ fileId: prefixedIdSchema("arf_") });
export type ArtifactDownloadParams = z.infer<typeof artifactDownloadParamsSchema>;

export const artifactDownloadResponseSchema = z.object({
  url: z.url(),
  expiresAt: timestampSchema,
});
export type ArtifactDownloadResponse = z.infer<typeof artifactDownloadResponseSchema>;
