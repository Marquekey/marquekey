import { artifactFiles, artifacts } from "@marquekey/db/artifacts";
import { productModes } from "@marquekey/db/products";
import { fromNumericDate, numericDate, SECONDS } from "@marquekey/platform/time";
import { and, asc, eq, gt, isNotNull, isNull, lte, or, sql } from "drizzle-orm";
import { recordEvent } from "../audit/audit.service.ts";
import { capabilityStatus } from "../capabilities/capabilities.service.ts";
import { type Deps, scopeOf, type Tx } from "../infra/context.ts";
import { AppError } from "../infra/errors.ts";
import { readSettings, readVendorSettings } from "../infra/settings.ts";
import { isSigningPaused } from "../instance-backups/instance-backups.restore.ts";
import { documentWindow } from "../licenses/licenses.documents.ts";
import { type ManifestLeaf, manifestSigner, signManifestBundles } from "../trust/trust.artifacts.ts";
import { eventOf } from "../trust/trust.service.ts";
import type { ActiveSigner } from "../trust/trust.sign.ts";
import type { ArtifactFileRow, ArtifactRow } from "./artifacts.service.ts";

export const VENDOR_VARIANT = "vendor";

type ReleaseFile = Pick<
  ArtifactFileRow,
  "id" | "platform" | "resellerId" | "filename" | "size" | "sha256" | "uploadedAt" | "purgedAt"
>;

const isServable = (file: ReleaseFile) => file.uploadedAt !== null && file.purgedAt === null;

export function variantFiles<File extends ReleaseFile>(files: readonly File[], resellerId: string | null): File[] {
  const servable = files.filter(isServable);
  const vendor = servable.filter((file) => file.resellerId === null);
  if (resellerId === null) {
    return vendor;
  }
  const own = servable.filter((file) => file.resellerId === resellerId);
  const replaced = new Set(own.map((file) => file.platform));
  return [...vendor.filter((file) => !replaced.has(file.platform)), ...own].sort(
    (a, b) => a.platform.localeCompare(b.platform) || a.id.localeCompare(b.id),
  );
}

function variantsOf(files: readonly ReleaseFile[]): Map<string, ReleaseFile[]> {
  const variants = new Map<string, ReleaseFile[]>();
  const vendor = variantFiles(files, null);
  if (vendor.length > 0) {
    variants.set(VENDOR_VARIANT, vendor);
  }
  for (const resellerId of new Set(files.filter(isServable).flatMap((file) => file.resellerId ?? []))) {
    variants.set(resellerId, variantFiles(files, resellerId));
  }
  return variants;
}

export function bundleOf(artifact: Pick<ArtifactRow, "manifests">, resellerId: string | null): string | null {
  const own = resellerId === null ? undefined : artifact.manifests[resellerId];
  return own ?? artifact.manifests[VENDOR_VARIANT] ?? null;
}

function leafOf(
  artifact: ArtifactRow,
  files: readonly ReleaseFile[],
  window: { iat: number; nbf: number; exp: number },
) {
  if (artifact.publishedAt === null) {
    throw new Error("only a published release has a manifest");
  }
  return {
    sub: artifact.id,
    name: artifact.slug,
    iat: window.iat,
    nbf: window.nbf,
    exp: window.exp,
    version: artifact.version,
    channel: artifact.channel,
    pub: numericDate(artifact.publishedAt),
    files: files.map((file) => ({
      path: file.filename,
      platform: file.platform,
      size: file.size,
      sha256: file.sha256,
    })),
  } satisfies ManifestLeaf;
}

async function windowOf(deps: Deps, tx: Tx, artifact: ArtifactRow, signer: ActiveSigner) {
  const settings = await readVendorSettings(tx, artifact.vendorId, [
    "artifacts.manifestDocumentDays",
    "documents.renewAfterFraction",
  ]);
  return documentWindow({
    now: deps.now(),
    lifeSeconds: settings["artifacts.manifestDocumentDays"] * SECONDS.day,
    mdl: signer.ceiling.mdl,
    certificateExp: signer.exp,
    cte: undefined,
    channel: "online",
    renewAfterFraction: settings["documents.renewAfterFraction"],
  });
}

async function writeManifests(
  tx: Tx,
  artifact: ArtifactRow,
  files: readonly ReleaseFile[],
  input: { signer: ActiveSigner; window: Awaited<ReturnType<typeof windowOf>> },
): Promise<ArtifactRow> {
  const { signer, window } = input;
  const leaves = new Map(
    [...variantsOf(files)].map(([variant, list]) => [variant, leafOf(artifact, list, window)] as const),
  );
  const manifests = await signManifestBundles(tx, signer, leaves);
  const [row] = await tx
    .update(artifacts)
    .set({
      manifests,
      manifestKid: signer.kid,
      manifestExpiresAt: fromNumericDate(window.exp),
      manifestRenewAt: fromNumericDate(window.renewAfter),
    })
    .where(eq(artifacts.id, artifact.id))
    .returning();
  if (!row) {
    throw new Error("the release was not updated");
  }
  return row;
}

export async function signRelease(
  deps: Deps,
  tx: Tx,
  artifact: ArtifactRow,
  files: readonly ReleaseFile[],
): Promise<ArtifactRow> {
  const signer = await manifestSigner(deps, tx, scopeOf(artifact));
  return writeManifests(tx, artifact, files, { signer, window: await windowOf(deps, tx, artifact, signer) });
}

async function resignRelease(deps: Deps, id: string): Promise<number> {
  return deps.db.transaction(async (tx) => {
    const [artifact] = await tx.select().from(artifacts).where(eq(artifacts.id, id)).for("update");
    if (artifact?.status !== "published") {
      return 0;
    }
    const signer = await manifestSigner(deps, tx, scopeOf(artifact));
    const window = await windowOf(deps, tx, artifact, signer);
    const lastsLonger = artifact.manifestExpiresAt === null || fromNumericDate(window.exp) > artifact.manifestExpiresAt;
    if (artifact.manifestKid === signer.kid && !lastsLonger) {
      return 0;
    }
    const files = await tx.select().from(artifactFiles).where(eq(artifactFiles.artifactId, id));
    await writeManifests(tx, artifact, files, { signer, window });
    await recordEvent(
      tx,
      { type: "system" },
      {
        action: "artifact.manifest_signed",
        ...eventOf(scopeOf(artifact), deps.now()),
        data: { artifactId: id, kid: signer.kid, exp: window.exp, reason: "resign" },
      },
    );
    return 1;
  });
}

async function dueReleases(deps: Deps, after: string, limit: number, now: Date) {
  return deps.db
    .select({ id: artifacts.id, vendorId: artifacts.vendorId })
    .from(artifacts)
    .innerJoin(
      productModes,
      and(
        eq(productModes.vendorId, artifacts.vendorId),
        eq(productModes.productId, artifacts.productId),
        eq(productModes.mode, artifacts.mode),
      ),
    )
    .where(
      and(
        eq(artifacts.status, "published"),
        gt(artifacts.id, after),
        isNotNull(productModes.activeIssuerKid),
        or(
          isNull(artifacts.manifestRenewAt),
          lte(artifacts.manifestRenewAt, now),
          sql`${artifacts.manifestKid} is distinct from ${productModes.activeIssuerKid}`,
        ),
      ),
    )
    .orderBy(asc(artifacts.id))
    .limit(limit);
}

export async function resignDueManifests(deps: Deps) {
  if (await isSigningPaused(deps.db)) {
    return 0;
  }
  const { "artifacts.resignBatchSize": batch } = await readSettings(deps.db, ["artifacts.resignBatchSize"]);
  const now = deps.now();
  const licensed = new Map<string, boolean>();
  let signed = 0;
  let after = "";
  for (;;) {
    const rows = await dueReleases(deps, after, batch, now);
    for (const row of rows) {
      after = row.id;
      if (!licensed.has(row.vendorId)) {
        const status = await capabilityStatus(deps, "distribution.artifacts", row.vendorId);
        licensed.set(row.vendorId, status === "enabled");
      }
      if (!licensed.get(row.vendorId)) {
        continue;
      }
      try {
        signed += await resignRelease(deps, row.id);
      } catch (error) {
        deps.log("artifacts.manifest_resign_failed", {
          vendorId: row.vendorId,
          artifactId: row.id,
          error: error instanceof AppError ? error.code : String(error),
        });
      }
    }
    if (rows.length < batch) {
      return signed;
    }
  }
}
