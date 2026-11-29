import { drizzle } from "drizzle-orm/postgres-js";
import { artifactDownloads, artifactFiles, artifactStorage, artifacts } from "../artifacts/artifacts.schema.ts";
import { defineFactory, fixtureId } from "./fixtures.ts";
import { fixtureHash, fixtureSealed } from "./values.ts";

export type ArtifactRow = typeof artifacts.$inferInsert;
export type ArtifactFileRow = typeof artifactFiles.$inferInsert;
export type ArtifactStorageRow = typeof artifactStorage.$inferInsert;
export type ArtifactDownloadRow = typeof artifactDownloads.$inferInsert;

export const makeArtifact = defineFactory<ArtifactRow>({
  build: (ctx, overrides) => ({
    id: fixtureId(ctx.random, "art_"),
    vendorId: ctx.tenant.vendorId,
    productId: ctx.tenant.productId,
    mode: ctx.tenant.mode,
    name: "Server",
    slug: "server",
    channel: "stable",
    version: `1.${ctx.random.bytes(2).readUInt16BE(0)}.0`,
    access: { states: ["valid", "grace"], plans: [], features: [], public: false, includeTrials: true },
    ...overrides,
  }),
  insert: async (ctx, row) => {
    await drizzle(ctx.sql).insert(artifacts).values(row);
  },
});

export const makeArtifactFile = defineFactory<ArtifactFileRow, { artifact: ArtifactRow } & Partial<ArtifactFileRow>>({
  build: (ctx, { artifact, ...overrides }) => {
    const id = fixtureId(ctx.random, "arf_");
    return {
      id,
      vendorId: ctx.tenant.vendorId,
      productId: ctx.tenant.productId,
      mode: ctx.tenant.mode,
      artifactId: artifact.id,
      platform: "linux-amd64",
      filename: "server-linux-amd64.tar.gz",
      contentType: "application/gzip",
      size: 1024,
      sha256: fixtureHash(ctx.random),
      storage: "local",
      storageKey: `${ctx.tenant.mode}/${ctx.tenant.productId}/${artifact.id}/${id}`,
      uploadedAt: new Date("2025-12-01T00:00:00Z"),
      ...overrides,
    };
  },
  insert: async (ctx, row) => {
    await drizzle(ctx.sql).insert(artifactFiles).values(row);
  },
});

export const makeArtifactStorage = defineFactory<ArtifactStorageRow>({
  build: (ctx, overrides) => ({
    vendorId: ctx.tenant.vendorId,
    kind: "s3",
    config: { region: "us-east-1", bucket: "releases" },
    credentialsEnc: fixtureSealed(ctx.random),
    ...overrides,
  }),
  insert: async (ctx, row) => {
    await drizzle(ctx.sql).insert(artifactStorage).values(row).onConflictDoNothing();
  },
});

export const makeArtifactDownload = defineFactory<
  ArtifactDownloadRow,
  { file: ArtifactFileRow } & Partial<ArtifactDownloadRow>
>({
  build: (ctx, { file, ...overrides }) => ({
    id: fixtureId(ctx.random, "adl_"),
    vendorId: ctx.tenant.vendorId,
    productId: ctx.tenant.productId,
    mode: ctx.tenant.mode,
    artifactFileId: file.id,
    via: "api",
    ...overrides,
  }),
  insert: async (ctx, row) => {
    await drizzle(ctx.sql).insert(artifactDownloads).values(row);
  },
});
