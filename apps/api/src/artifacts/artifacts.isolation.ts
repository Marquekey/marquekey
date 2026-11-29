import { createHash } from "node:crypto";
import {
  makeArtifact,
  makeArtifactDownload,
  makeArtifactFile,
  makeArtifactStorage,
} from "@marquekey/db/testing/artifacts.factory";
import type { FixtureContext } from "@marquekey/db/testing/fixtures";
import { makeReseller } from "@marquekey/db/testing/resellers.factory";
import { seedSharedProduct } from "@marquekey/db/testing/seed-product";
import { withSigner } from "../activations/activations.isolation.ts";
import { VENDOR_VARIANT } from "./artifacts.manifest.ts";

const PUBLISHED_AT = new Date("2026-01-01T00:00:00Z");
const MANIFESTS = { [VENDOR_VARIANT]: "mkb1.isolation" };
const YANKED_AT = new Date("2026-01-02T00:00:00Z");

export const UPLOAD_PROBE = new TextEncoder().encode("isolation upload probe");

export async function seedReleases(ctx: FixtureContext) {
  const draft = await makeArtifact(ctx);
  const open = await makeArtifact(ctx, {
    status: "published",
    publishedAt: PUBLISHED_AT,
    manifests: MANIFESTS,
    access: { states: ["valid", "grace"], plans: [], features: [], public: true, includeTrials: true },
  });
  const file = await makeArtifactFile(ctx, { artifact: open });
  await makeArtifactFile(ctx, {
    artifact: draft,
    uploadedAt: null,
    size: UPLOAD_PROBE.length,
    sha256: createHash("sha256").update(UPLOAD_PROBE).digest("hex"),
  });
  const withdrawn = await makeArtifact(ctx, { status: "yanked", publishedAt: PUBLISHED_AT, yankedAt: YANKED_AT });
  await makeArtifactFile(ctx, { artifact: withdrawn });
  await makeArtifactDownload(ctx, { file });
}

export async function seed(base: FixtureContext) {
  const ctx = await seedSharedProduct(base);
  if (ctx.tenant.resellerId !== null) {
    const artifact = await makeArtifact(ctx);
    const file = await makeArtifactFile(ctx, { artifact, resellerId: ctx.tenant.resellerId, uploadedAt: null });
    await makeArtifactDownload(ctx, { file });
    return;
  }
  await withSigner(ctx);
  await makeArtifactStorage(ctx, {
    kind: "local",
    config: {},
    credentialsEnc: null,
    verifiedAt: new Date("2026-01-01T00:00:00Z"),
  });
  await makeReseller(ctx);
  await seedReleases(ctx);
  const ready = await makeArtifact(ctx);
  await makeArtifactFile(ctx, { artifact: ready });
}
