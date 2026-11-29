import { rm } from "node:fs/promises";
import { modeSchema } from "@marquekey/contracts/primitives";
import type { Db, Tx } from "@marquekey/db";
import { type ArtifactAccess, artifactFiles, artifacts } from "@marquekey/db/artifacts";
import { productModes } from "@marquekey/db/products";
import { resellers } from "@marquekey/db/resellers";
import { FORMAT_LIMITS } from "@marquekey/format/schemas";
import { defineMessage } from "@marquekey/i18n";
import { newId } from "@marquekey/platform/ids";
import { addDays } from "@marquekey/platform/time";
import { and, asc, count, eq, gte, inArray, isNotNull, isNull, type SQL, sql } from "drizzle-orm";
import { principalActor, recordForPrincipal } from "../audit/audit.service.ts";
import {
  assertCapabilityEnabled,
  capabilityLimit,
  limitReachedInTransaction,
} from "../capabilities/capabilities.service.ts";
import type { Deps, Principal } from "../infra/context.ts";
import { AppError, isUniqueViolation, notFound } from "../infra/errors.ts";
import { afterPosition, type Keyset, orderOf, type PageRequest, pageWindow, toPage } from "../infra/pagination.ts";
import { ownedProduct } from "../infra/products.ts";
import { instanceSetting, vendorSetting } from "../infra/settings.ts";
import { signRelease } from "./artifacts.manifest.ts";
import { assertVendorCredential, visibleTo } from "./artifacts.principal.ts";
import {
  assertUsable,
  objectExists,
  presignUpload,
  putSpooled,
  removeLocal,
  removeStoredFile,
  resolveStorage,
  spoolUpload,
  statLocal,
  type UploadTarget,
  writeLocal,
} from "./artifacts.storage.ts";

export type ArtifactRow = typeof artifacts.$inferSelect;
export type ArtifactFileRow = typeof artifactFiles.$inferSelect;

const ARTIFACTS_ORDER: Keyset = { sort: artifacts.createdAt, id: artifacts.id, direction: "desc" };
const ARTIFACT_NOT_FOUND = defineMessage("release not found");
const FILE_NOT_FOUND = defineMessage("file not found");

export function fileView(row: ArtifactFileRow) {
  return {
    id: row.id,
    artifactId: row.artifactId,
    platform: row.platform,
    resellerId: row.resellerId,
    filename: row.filename,
    contentType: row.contentType,
    size: row.size,
    sha256: row.sha256,
    storage: row.storage,
    uploadedAt: row.uploadedAt?.toISOString() ?? null,
    purgedAt: row.purgedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

export function artifactView(row: ArtifactRow, files: readonly ArtifactFileRow[]) {
  return {
    id: row.id,
    productId: row.productId,
    mode: modeSchema.parse(row.mode),
    name: row.name,
    slug: row.slug,
    channel: row.channel,
    version: row.version,
    notesMd: row.notesMd,
    access: row.access,
    status: row.status,
    publishedAt: row.publishedAt?.toISOString() ?? null,
    yankedAt: row.yankedAt?.toISOString() ?? null,
    yankReason: row.yankReason,
    files: files.map(fileView),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

async function filesOf(db: Db | Tx, principal: Principal, ids: readonly string[]) {
  const byArtifact = new Map<string, ArtifactFileRow[]>();
  if (ids.length === 0) {
    return byArtifact;
  }
  const rows = await db
    .select()
    .from(artifactFiles)
    .where(
      and(
        eq(artifactFiles.vendorId, principal.vendorId),
        eq(artifactFiles.mode, principal.mode),
        inArray(artifactFiles.artifactId, [...ids]),
      ),
    )
    .orderBy(asc(artifactFiles.platform), asc(artifactFiles.id));
  for (const row of rows) {
    byArtifact.set(row.artifactId, [...(byArtifact.get(row.artifactId) ?? []), row]);
  }
  return byArtifact;
}

export async function ownedArtifact(
  db: Db | Tx,
  principal: Principal,
  id: string,
  lock?: "update",
): Promise<ArtifactRow> {
  const query = db
    .select()
    .from(artifacts)
    .where(and(visibleTo(principal, artifacts), eq(artifacts.id, id)));
  const [row] = lock ? await query.for(lock) : await query;
  if (!row) {
    throw new AppError("not_found", ARTIFACT_NOT_FOUND);
  }
  return row;
}

export interface ArtifactFilters {
  productId?: string | undefined;
  channel?: string | undefined;
  slug?: string | undefined;
  status?: ArtifactRow["status"] | undefined;
}

export async function listArtifacts(deps: Deps, principal: Principal, request: PageRequest & ArtifactFilters) {
  const window = await pageWindow(deps.db, request, "art_");
  const filters: (SQL | undefined)[] = [
    request.productId === undefined ? undefined : eq(artifacts.productId, request.productId),
    request.channel === undefined ? undefined : eq(artifacts.channel, request.channel),
    request.slug === undefined ? undefined : eq(artifacts.slug, request.slug),
    request.status === undefined ? undefined : eq(artifacts.status, request.status),
  ];
  const rows = await deps.db
    .select()
    .from(artifacts)
    .where(and(visibleTo(principal, artifacts), ...filters, afterPosition(window, ARTIFACTS_ORDER)))
    .orderBy(...orderOf(ARTIFACTS_ORDER))
    .limit(window.limit + 1);
  const files = await filesOf(
    deps.db,
    principal,
    rows.slice(0, window.limit).map((row) => row.id),
  );
  return toPage(
    rows,
    window,
    (row) => ({ key: row.createdAt, id: row.id }),
    (row) => artifactView(row, files.get(row.id) ?? []),
  );
}

export async function getArtifact(deps: Deps, principal: Principal, id: string) {
  const row = await ownedArtifact(deps.db, principal, id);
  return artifactView(row, (await filesOf(deps.db, principal, [id])).get(id) ?? []);
}

export interface ArtifactInput {
  productId: string;
  name: string;
  slug: string;
  channel: string;
  version: string;
  notesMd: string;
  access: ArtifactAccess;
}

function exists() {
  return new AppError(
    "artifact_exists",
    defineMessage("a release with this channel, name and version already exists in this product"),
    {},
    { setting: "version" },
  );
}

export async function createArtifact(deps: Deps, principal: Principal, input: ArtifactInput) {
  assertVendorCredential(principal);
  const now = deps.now();
  return deps.db
    .transaction(async (tx) => {
      const product = await ownedProduct(tx, principal, input.productId, "update");
      if (product.archivedAt !== null) {
        throw new AppError("product_archived", defineMessage("the product is archived"));
      }
      const [modeRow] = await tx
        .select({ mode: productModes.mode })
        .from(productModes)
        .where(
          and(
            eq(productModes.vendorId, principal.vendorId),
            eq(productModes.productId, input.productId),
            eq(productModes.mode, principal.mode),
          ),
        );
      if (!modeRow) {
        throw notFound("product");
      }
      const [row] = await tx
        .insert(artifacts)
        .values({
          id: newId("art_", now),
          vendorId: principal.vendorId,
          productId: input.productId,
          mode: principal.mode,
          name: input.name,
          slug: input.slug,
          channel: input.channel,
          version: input.version,
          notesMd: input.notesMd,
          access: input.access,
          createdAt: now,
          updatedAt: now,
        })
        .returning();
      if (!row) {
        throw new Error("the release was not created");
      }
      await recordForPrincipal(tx, principal, {
        action: "artifact.created",
        vendorId: principal.vendorId,
        productId: row.productId,
        mode: principal.mode,
        at: now,
        data: { artifactId: row.id, channel: row.channel, slug: row.slug, version: row.version },
      });
      return artifactView(row, []);
    })
    .catch((error: unknown) => {
      throw isUniqueViolation(error) ? exists() : error;
    });
}

export interface ArtifactPatch {
  name?: string | undefined;
  notesMd?: string | undefined;
  access?: ArtifactAccess | undefined;
}

export async function updateArtifact(deps: Deps, principal: Principal, id: string, patch: ArtifactPatch) {
  assertVendorCredential(principal);
  const now = deps.now();
  return deps.db.transaction(async (tx) => {
    const before = await ownedArtifact(tx, principal, id, "update");
    assertNotYanked(before);
    const values = {
      name: patch.name ?? before.name,
      notesMd: patch.notesMd ?? before.notesMd,
      access: patch.access ?? before.access,
      updatedAt: now,
    };
    const [row] = await tx.update(artifacts).set(values).where(eq(artifacts.id, id)).returning();
    await recordForPrincipal(tx, principal, {
      action: "artifact.updated",
      vendorId: principal.vendorId,
      productId: before.productId,
      mode: principal.mode,
      at: now,
      data: {
        artifactId: id,
        changed: [
          ...(patch.name === undefined ? [] : ["name"]),
          ...(patch.notesMd === undefined ? [] : ["notesMd"]),
          ...(patch.access === undefined ? [] : ["access"]),
        ],
      },
    });
    return artifactView(row as ArtifactRow, (await filesOf(tx, principal, [id])).get(id) ?? []);
  });
}

function assertNotYanked(row: ArtifactRow) {
  if (row.status === "yanked") {
    throw new AppError("artifact_status_conflict", defineMessage("the release was withdrawn and cannot change"));
  }
}

export interface FileInput {
  platform: string;
  filename: string;
  contentType: string;
  size: number;
  sha256: string;
  resellerId?: string | undefined;
}

async function assertFitsManifest(tx: Tx, artifact: ArtifactRow, input: FileInput) {
  const present = await tx
    .select({ platform: artifactFiles.platform, filename: artifactFiles.filename })
    .from(artifactFiles)
    .where(
      and(
        eq(artifactFiles.vendorId, artifact.vendorId),
        eq(artifactFiles.mode, artifact.mode),
        eq(artifactFiles.artifactId, artifact.id),
      ),
    );
  const name = input.filename.toLowerCase();
  if (present.some((file) => file.platform !== input.platform && file.filename.toLowerCase() === name)) {
    throw new AppError(
      "artifact_file_exists",
      defineMessage("another platform of this release already uses the file name {filename}"),
      { filename: input.filename },
      { setting: "filename" },
    );
  }
  const platforms = new Set([...present.map((file) => file.platform), input.platform]);
  if (platforms.size > FORMAT_LIMITS.manifestFiles) {
    throw new AppError("invalid_request", defineMessage("a release cannot have more than {max} platforms"), {
      max: FORMAT_LIMITS.manifestFiles,
    });
  }
}

export type FileCreated = ReturnType<typeof fileView> & { upload: UploadTarget };

export async function addArtifactFile(
  deps: Deps,
  principal: Principal,
  id: string,
  input: FileInput,
): Promise<FileCreated> {
  assertVendorCredential(principal);
  const maxBytes = await instanceSetting(deps.db, "artifacts.maxFileBytes");
  if (input.size > maxBytes) {
    throw new AppError("artifact_too_large", defineMessage("the file is larger than the instance allows"), {
      maxBytes,
    });
  }
  if (input.resellerId !== undefined) {
    await assertCapabilityEnabled(deps, "resellers.issuers", principal.vendorId);
  }
  const now = deps.now();
  return deps.db
    .transaction(async (tx) => {
      const artifact = await ownedArtifact(tx, principal, id, "update");
      assertNotYanked(artifact);
      if (input.resellerId !== undefined) {
        const [reseller] = await tx
          .select({ id: resellers.id })
          .from(resellers)
          .where(
            and(
              eq(resellers.vendorId, principal.vendorId),
              eq(resellers.productId, artifact.productId),
              eq(resellers.mode, principal.mode),
              eq(resellers.id, input.resellerId),
            ),
          );
        if (!reseller) {
          throw new AppError("not_found", defineMessage("reseller not found"));
        }
      }
      await assertFitsManifest(tx, artifact, input);
      const storage = await resolveStorage(deps, tx, principal.vendorId);
      assertUsable(storage);
      const fileId = newId("arf_", now);
      const key = `${principal.mode}/${artifact.productId}/${artifact.id}/${fileId}`;
      const [row] = await tx
        .insert(artifactFiles)
        .values({
          id: fileId,
          vendorId: principal.vendorId,
          productId: artifact.productId,
          mode: principal.mode,
          artifactId: artifact.id,
          platform: input.platform,
          resellerId: input.resellerId ?? null,
          filename: input.filename,
          contentType: input.contentType,
          size: input.size,
          sha256: input.sha256,
          storage: storage.kind,
          storageKey: key,
          createdAt: now,
        })
        .returning();
      if (!row) {
        throw new Error("the file was not created");
      }
      await tx.update(artifacts).set({ updatedAt: now }).where(eq(artifacts.id, artifact.id));
      await recordForPrincipal(tx, principal, {
        action: "artifact.file_added",
        vendorId: principal.vendorId,
        productId: artifact.productId,
        mode: principal.mode,
        at: now,
        data: { artifactId: artifact.id, fileId, platform: input.platform, resellerId: input.resellerId ?? null },
      });
      const ttl = await vendorSetting(tx, principal.vendorId, "artifacts.uploadUrlTtlSeconds");
      const upload: UploadTarget =
        storage.kind === "s3"
          ? presignUpload(deps, storage, key, ttl, input.sha256)
          : {
              method: "PUT",
              url: new URL(
                `/v1/artifacts/${artifact.id}/files/${fileId}/content`,
                deps.config.MARQUEKEY_PUBLIC_URL,
              ).toString(),
              headers: { "content-type": "application/octet-stream" },
              expiresAt: new Date(now.getTime() + ttl * 1000).toISOString(),
              needsCredential: true,
            };
      return { ...fileView(row), upload };
    })
    .catch((error: unknown) => {
      throw isUniqueViolation(error)
        ? new AppError(
            "artifact_file_exists",
            defineMessage("the release already has a file for this platform"),
            {},
            { setting: "platform" },
          )
        : error;
    });
}

export async function uploadFileContent(
  deps: Deps,
  principal: Principal,
  id: string,
  fileId: string,
  source: ReadableStream<Uint8Array> | null,
) {
  assertVendorCredential(principal);
  const artifact = await ownedArtifact(deps.db, principal, id);
  assertNotYanked(artifact);
  const [file] = await deps.db
    .select()
    .from(artifactFiles)
    .where(
      and(
        eq(artifactFiles.vendorId, principal.vendorId),
        eq(artifactFiles.mode, principal.mode),
        eq(artifactFiles.artifactId, id),
        eq(artifactFiles.id, fileId),
      ),
    );
  if (!file) {
    throw new AppError("not_found", FILE_NOT_FOUND);
  }
  if (file.uploadedAt !== null) {
    throw new AppError("artifact_status_conflict", defineMessage("the file was already uploaded"));
  }
  const body = source ?? new ReadableStream({ start: (controller) => controller.close() });
  if (file.storage === "local") {
    await storeLocalContent(deps, file, body);
  } else {
    await storeS3Content(deps, file, body);
  }
  const now = deps.now();
  await deps.db.transaction(async (tx) => {
    const locked = await ownedArtifact(tx, principal, id, "update");
    assertNotYanked(locked);
    await tx.update(artifactFiles).set({ uploadedAt: now }).where(eq(artifactFiles.id, fileId));
    if (locked.status === "published") {
      await resignWithFiles(deps, tx, principal, locked);
    }
  });
  return fileView({ ...file, uploadedAt: now });
}

function uploadMismatch() {
  return new AppError(
    "artifact_upload_mismatch",
    defineMessage("the uploaded file does not match its declared size or checksum"),
  );
}

async function storeLocalContent(deps: Deps, file: ArtifactFileRow, body: ReadableStream<Uint8Array>) {
  const written = await writeLocal(deps, file.vendorId, file.storageKey, body, file.size);
  if (written.size !== file.size || written.sha256 !== file.sha256) {
    await removeLocal(deps, file.vendorId, file.storageKey);
    throw uploadMismatch();
  }
}

async function storeS3Content(deps: Deps, file: ArtifactFileRow, body: ReadableStream<Uint8Array>) {
  const storage = await resolveStorage(deps, deps.db, file.vendorId);
  if (storage.kind !== "s3") {
    throw new AppError("not_found", FILE_NOT_FOUND);
  }
  assertUsable(storage);
  const spooled = await spoolUpload(deps, file.vendorId, body, file.size);
  try {
    if (spooled.size !== file.size || spooled.sha256 !== file.sha256) {
      throw uploadMismatch();
    }
    await putSpooled(deps, deps.db, storage, file.storageKey, spooled.path);
  } finally {
    await rm(spooled.path, { force: true });
  }
}

async function resignWithFiles(deps: Deps, tx: Tx, principal: Principal, artifact: ArtifactRow) {
  const files = (await filesOf(tx, principal, [artifact.id])).get(artifact.id) ?? [];
  const row = await signRelease(deps, tx, artifact, files);
  await recordForPrincipal(tx, principal, {
    action: "artifact.manifest_signed",
    vendorId: principal.vendorId,
    productId: artifact.productId,
    mode: principal.mode,
    at: deps.now(),
    data: { artifactId: artifact.id, kid: row.manifestKid, reason: "files_added" },
  });
  return row;
}

async function settleUploads(deps: Deps, tx: Tx, principal: Principal, files: readonly ArtifactFileRow[], now: Date) {
  const storage = await resolveStorage(deps, tx, principal.vendorId);
  for (const file of files) {
    if (file.uploadedAt !== null) {
      continue;
    }
    let found: { size: number } | null = null;
    if (file.storage === "local") {
      found = await statLocal(deps, principal.vendorId, file.storageKey);
    } else if (storage.kind === "s3") {
      found = await objectExists(deps, tx, storage, principal.vendorId, file.storageKey);
    }
    if (!found || found.size !== file.size) {
      throw new AppError("artifact_not_ready", defineMessage("the file {filename} was not uploaded yet"), {
        filename: file.filename,
      });
    }
    await tx.update(artifactFiles).set({ uploadedAt: now }).where(eq(artifactFiles.id, file.id));
  }
}

const RELEASE_LIMIT_WINDOW_DAYS = 365;

async function assertReleaseFits(deps: Deps, tx: Tx, principal: Principal, now: Date) {
  const gate = { ...deps, db: tx };
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`distribution.artifacts:${principal.vendorId}`}))`);
  const limit = await capabilityLimit(gate, "distribution.artifacts", principal.vendorId);
  if (limit === null) {
    return;
  }
  const [row] = await tx
    .select({ used: count() })
    .from(artifacts)
    .where(
      and(
        eq(artifacts.vendorId, principal.vendorId),
        isNotNull(artifacts.publishedAt),
        gte(artifacts.publishedAt, addDays(now, -RELEASE_LIMIT_WINDOW_DAYS)),
      ),
    );
  const used = row?.used ?? 0;
  if (used >= limit) {
    throw await limitReachedInTransaction(
      gate,
      { vendorId: principal.vendorId, limitKey: "distribution.artifacts", used, actor: principalActor(principal) },
      limit,
    );
  }
}

export async function publishArtifact(deps: Deps, principal: Principal, id: string) {
  assertVendorCredential(principal);
  const now = deps.now();
  return deps.db.transaction(async (tx) => {
    const before = await ownedArtifact(tx, principal, id, "update");
    assertNotYanked(before);
    const files = (await filesOf(tx, principal, [id])).get(id) ?? [];
    if (before.status === "published") {
      if (files.every((file) => file.uploadedAt !== null)) {
        return artifactView(before, files);
      }
      await settleUploads(deps, tx, principal, files, now);
      const row = await resignWithFiles(deps, tx, principal, before);
      return artifactView(row, (await filesOf(tx, principal, [id])).get(id) ?? []);
    }
    if (files.length === 0) {
      throw new AppError("artifact_not_ready", defineMessage("the release has no files"));
    }
    await assertReleaseFits(deps, tx, principal, now);
    await settleUploads(deps, tx, principal, files, now);
    const [published] = await tx
      .update(artifacts)
      .set({ status: "published", publishedAt: now, updatedAt: now })
      .where(eq(artifacts.id, id))
      .returning();
    const settled = (await filesOf(tx, principal, [id])).get(id) ?? [];
    const row = await signRelease(deps, tx, published as ArtifactRow, settled);
    await recordForPrincipal(tx, principal, {
      action: "artifact.published",
      vendorId: principal.vendorId,
      productId: before.productId,
      mode: principal.mode,
      at: now,
      data: { artifactId: id, channel: before.channel, slug: before.slug, version: before.version },
    });
    return artifactView(row, settled);
  });
}

export async function yankArtifact(deps: Deps, principal: Principal, id: string, reason: string | undefined) {
  assertVendorCredential(principal);
  const now = deps.now();
  return deps.db.transaction(async (tx) => {
    const before = await ownedArtifact(tx, principal, id, "update");
    const files = (await filesOf(tx, principal, [id])).get(id) ?? [];
    if (before.status === "yanked") {
      return artifactView(before, files);
    }
    if (before.status === "draft") {
      throw new AppError(
        "artifact_status_conflict",
        defineMessage("a release that was not published cannot be withdrawn"),
      );
    }
    const [row] = await tx
      .update(artifacts)
      .set({ status: "yanked", yankedAt: now, yankReason: reason ?? null, updatedAt: now })
      .where(eq(artifacts.id, id))
      .returning();
    await recordForPrincipal(tx, principal, {
      action: "artifact.yanked",
      vendorId: principal.vendorId,
      productId: before.productId,
      mode: principal.mode,
      at: now,
      data: {
        artifactId: id,
        channel: before.channel,
        slug: before.slug,
        version: before.version,
        reason: reason ?? null,
      },
    });
    return artifactView(row as ArtifactRow, files);
  });
}

export async function purgeArtifact(deps: Deps, principal: Principal, id: string) {
  assertVendorCredential(principal);
  const artifact = await ownedArtifact(deps.db, principal, id);
  if (artifact.status !== "yanked") {
    throw new AppError("artifact_status_conflict", defineMessage("only a withdrawn release can be purged"));
  }
  const files = await deps.db
    .select()
    .from(artifactFiles)
    .where(
      and(
        eq(artifactFiles.vendorId, principal.vendorId),
        eq(artifactFiles.mode, principal.mode),
        eq(artifactFiles.artifactId, id),
        isNull(artifactFiles.purgedAt),
      ),
    );
  for (const file of files) {
    await removeStoredFile(deps, deps.db, file);
  }
  const now = deps.now();
  await deps.db.transaction(async (tx) => {
    await tx
      .update(artifactFiles)
      .set({ purgedAt: now })
      .where(
        and(
          eq(artifactFiles.vendorId, principal.vendorId),
          eq(artifactFiles.artifactId, id),
          isNull(artifactFiles.purgedAt),
        ),
      );
    if (files.length > 0) {
      await recordForPrincipal(tx, principal, {
        action: "artifact.purged",
        vendorId: principal.vendorId,
        productId: artifact.productId,
        mode: principal.mode,
        at: now,
        data: { artifactId: id, files: files.length },
      });
    }
  });
  return getArtifact(deps, principal, id);
}
