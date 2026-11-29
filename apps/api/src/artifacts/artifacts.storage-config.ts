import { randomBytes } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { artifactFiles, artifactStorage } from "@marquekey/db/artifacts";
import { defineMessage } from "@marquekey/i18n";
import { and, count, desc, eq, isNull } from "drizzle-orm";
import { recordForPrincipal } from "../audit/audit.service.ts";
import type { Deps, Principal } from "../infra/context.ts";
import { AppError, messageOf } from "../infra/errors.ts";
import { instanceSetting } from "../infra/settings.ts";
import type { S3ConfigValue, S3SecretsValue } from "../storage-destinations/storage-destinations.s3.ts";
import { assertVendorCredential } from "./artifacts.principal.ts";
import {
  artifactStorageAad,
  localPath,
  openObjectStore,
  PROBE_FOLDER,
  type ResolvedStorage,
  resolveStorage,
} from "./artifacts.storage.ts";

export type StorageInput =
  | { kind: "local" }
  | { kind: "s3"; config: S3ConfigValue; credentials?: S3SecretsValue | undefined };

export async function storageView(deps: Deps, principal: Principal) {
  const storage = await resolveStorage(deps, deps.db, principal.vendorId);
  return viewOf(storage, await instanceSetting(deps.db, "artifacts.maxFileBytes"));
}

function viewOf(storage: ResolvedStorage, maxFileBytes: number) {
  return {
    kind: storage.kind,
    config: storage.kind === "s3" ? storage.config : null,
    hasCredentials: storage.kind === "s3",
    isDefault: storage.isDefault,
    verifiedAt: storage.verifiedAt?.toISOString() ?? null,
    maxFileBytes,
  };
}

function inUse() {
  return new AppError(
    "artifact_storage_in_use",
    defineMessage("the new storage does not hold the files of existing releases"),
  );
}

export async function putStorage(deps: Deps, principal: Principal, input: StorageInput) {
  assertVendorCredential(principal);
  const now = deps.now();
  return deps.db.transaction(async (tx) => {
    const [current] = await tx
      .select()
      .from(artifactStorage)
      .where(eq(artifactStorage.vendorId, principal.vendorId))
      .for("update");
    if (input.kind === "local") {
      const [remote] = await tx
        .select({ total: count() })
        .from(artifactFiles)
        .where(
          and(
            eq(artifactFiles.vendorId, principal.vendorId),
            eq(artifactFiles.storage, "s3"),
            isNull(artifactFiles.purgedAt),
          ),
        );
      if ((remote?.total ?? 0) > 0) {
        throw inUse();
      }
    }
    let credentialsEnc: string | null = null;
    if (input.kind === "s3") {
      if (input.credentials) {
        credentialsEnc = await deps.secrets.seal(
          tx,
          { vendorId: principal.vendorId },
          JSON.stringify(input.credentials),
          artifactStorageAad(principal.vendorId),
        );
      } else if (current?.kind === "s3") {
        credentialsEnc = current.credentialsEnc;
      } else {
        throw new AppError(
          "invalid_request",
          defineMessage("credentials: required for S3 storage"),
          {},
          { setting: "credentials" },
        );
      }
    }
    const values = {
      kind: input.kind,
      config: input.kind === "s3" ? input.config : {},
      credentialsEnc,
      verifiedAt: null,
      updatedAt: now,
    };
    await tx
      .insert(artifactStorage)
      .values({ vendorId: principal.vendorId, ...values, createdAt: now })
      .onConflictDoUpdate({ target: artifactStorage.vendorId, set: values });
    await recordForPrincipal(tx, principal, {
      action: "artifact_storage.updated",
      vendorId: principal.vendorId,
      at: now,
      data: { kind: input.kind },
    });
    return viewOf(
      await resolveStorage(deps, tx, principal.vendorId),
      await instanceSetting(tx, "artifacts.maxFileBytes"),
    );
  });
}

function unreachable(step: string, error: unknown) {
  return new AppError("storage_destination_unreachable", defineMessage("the {step} step failed: {message}"), {
    step,
    message: messageOf(error),
  });
}

async function probeLocal(deps: Deps, vendorId: string) {
  const key = `test/probe/${randomBytes(6).toString("hex")}`;
  const path = localPath(deps, vendorId, key);
  const body = randomBytes(32);
  let step = "write";
  try {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, body);
    step = "read";
    if (!(await readFile(path)).equals(body)) {
      throw new Error("the file read back is different");
    }
    step = "delete";
    await rm(path);
  } catch (error) {
    throw unreachable(step, error);
  }
}

async function probeRemote(deps: Deps, vendorId: string, storage: Extract<ResolvedStorage, { kind: "s3" }>) {
  const store = await openObjectStore(deps, deps.db, storage);
  const key = `${PROBE_FOLDER}/${randomBytes(12).toString("hex")}`;
  const body = randomBytes(32);
  let step = "write";
  try {
    await store.putBytes(key, body);
    step = "list";
    if (!(await store.list(key)).some((entry) => entry.key === key)) {
      throw new Error("the object written is not in the listing");
    }
    step = "read";
    if (!Buffer.from(await store.read(key)).equals(body)) {
      throw new Error("the object read back is different");
    }
    step = "delete";
    await store.remove(key);
  } catch (error) {
    throw unreachable(step, error);
  }
  const sampleSize = await instanceSetting(deps.db, "artifacts.verifySampleSize");
  const sample = await deps.db
    .select({ storageKey: artifactFiles.storageKey, size: artifactFiles.size })
    .from(artifactFiles)
    .where(and(eq(artifactFiles.vendorId, vendorId), eq(artifactFiles.storage, "s3"), isNull(artifactFiles.purgedAt)))
    .orderBy(desc(artifactFiles.createdAt))
    .limit(sampleSize);
  for (const file of sample) {
    const found = (
      await store.list(file.storageKey).catch((error: unknown) => {
        throw unreachable("list", error);
      })
    ).find((entry) => entry.key === file.storageKey);
    if (!found || found.sizeBytes !== file.size) {
      throw inUse();
    }
  }
}

export async function verifyStorage(deps: Deps, principal: Principal) {
  assertVendorCredential(principal);
  const storage = await resolveStorage(deps, deps.db, principal.vendorId);
  if (storage.kind === "s3") {
    await probeRemote(deps, principal.vendorId, storage);
  } else {
    await probeLocal(deps, principal.vendorId);
  }
  const now = deps.now();
  await deps.db.transaction(async (tx) => {
    const updated = await tx
      .update(artifactStorage)
      .set({ verifiedAt: now, updatedAt: now })
      .where(eq(artifactStorage.vendorId, principal.vendorId))
      .returning({ vendorId: artifactStorage.vendorId });
    if (updated.length === 0) {
      await tx.insert(artifactStorage).values({
        vendorId: principal.vendorId,
        kind: "local",
        config: {},
        verifiedAt: now,
        createdAt: now,
        updatedAt: now,
      });
    }
    await recordForPrincipal(tx, principal, {
      action: "artifact_storage.updated",
      vendorId: principal.vendorId,
      at: now,
      data: { kind: storage.kind, verified: true },
    });
  });
  return viewOf(
    await resolveStorage(deps, deps.db, principal.vendorId),
    await instanceSetting(deps.db, "artifacts.maxFileBytes"),
  );
}
