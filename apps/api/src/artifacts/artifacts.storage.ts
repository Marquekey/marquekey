import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdir, readFile, rename, rm, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { artifactStorage } from "@marquekey/db/artifacts";
import { defineMessage } from "@marquekey/i18n";
import { addSeconds } from "@marquekey/platform/time";
import { eq } from "drizzle-orm";
import type { Deps } from "../infra/context.ts";
import type { Executor } from "../infra/crypto.ts";
import { AppError } from "../infra/errors.ts";
import { fileStream } from "../infra/files.ts";
import { readSettings } from "../infra/settings.ts";
import {
  endpointOf,
  type ObjectStore,
  openS3Store,
  S3Config,
  type S3ConfigValue,
  S3Secrets,
  type S3SecretsValue,
} from "../storage-destinations/storage-destinations.s3.ts";
import { presignS3Url } from "./artifacts.presign.ts";

export const PROBE_FOLDER = ".marquekey-probe";
const SPOOL_FOLDER = ".spool";

const KEY_PATTERN = /^(test|live|e_[a-z0-9-]{1,20})(\/[A-Za-z0-9_]+){2,}$/;
const VENDOR_ID_PATTERN = /^[A-Za-z0-9_]+$/;
const LOCAL_URL_LABEL = "artifacts:local-url:v1";

export function artifactStorageAad(vendorId: string) {
  return `artifact_storage:${vendorId}:credentials`;
}

export type ResolvedStorage =
  | { kind: "local"; verifiedAt: Date | null; isDefault: boolean }
  | {
      kind: "s3";
      verifiedAt: Date | null;
      isDefault: false;
      config: S3ConfigValue;
      secrets: S3SecretsValue;
    };

export async function resolveStorage(deps: Deps, db: Executor, vendorId: string): Promise<ResolvedStorage> {
  const [row] = await db.select().from(artifactStorage).where(eq(artifactStorage.vendorId, vendorId));
  if (!row) {
    return { kind: "local", verifiedAt: null, isDefault: true };
  }
  if (row.kind === "local") {
    return { kind: "local", verifiedAt: row.verifiedAt, isDefault: false };
  }
  const secrets = S3Secrets.parse(
    JSON.parse(await deps.secrets.open(db, { vendorId }, row.credentialsEnc ?? "", artifactStorageAad(vendorId))),
  );
  return { kind: "s3", verifiedAt: row.verifiedAt, isDefault: false, config: S3Config.parse(row.config), secrets };
}

export function isUsable(storage: ResolvedStorage): boolean {
  return storage.kind === "local" || storage.verifiedAt !== null;
}

export function assertUsable(storage: ResolvedStorage) {
  if (!isUsable(storage)) {
    throw new AppError(
      "artifact_storage_unverified",
      defineMessage("the file storage must be verified before it is used"),
    );
  }
}

export async function openObjectStore(
  deps: Deps,
  db: Executor,
  storage: Extract<ResolvedStorage, { kind: "s3" }>,
): Promise<ObjectStore> {
  const settings = await readSettings(db, [
    "instance.profile",
    "storageDestinations.allowPrivateAddresses",
    "storageDestinations.requestTimeoutSeconds",
  ]);
  return openS3Store(
    deps.outbound,
    storage.config,
    storage.secrets,
    {
      allowPrivate: settings["instance.profile"] !== "cloud" && settings["storageDestinations.allowPrivateAddresses"],
      timeoutMs: settings["storageDestinations.requestTimeoutSeconds"] * 1000,
    },
    deps.now,
  );
}

function objectKey(config: S3ConfigValue, key: string) {
  return config.folder ? `${config.folder}/${key}` : key;
}

export interface UploadTarget {
  method: "PUT";
  url: string;
  headers: Record<string, string>;
  expiresAt: string;
  needsCredential: boolean;
}

export function presignUpload(
  deps: Pick<Deps, "now">,
  storage: Extract<ResolvedStorage, { kind: "s3" }>,
  key: string,
  ttlSeconds: number,
  sha256: string,
): UploadTarget {
  const now = deps.now();
  const headers = { "x-amz-checksum-sha256": Buffer.from(sha256, "hex").toString("base64") };
  const url = presignS3Url({
    method: "PUT",
    endpoint: endpointOf(storage.config),
    region: storage.config.region,
    bucket: storage.config.bucket,
    key: objectKey(storage.config, key),
    accessKeyId: storage.secrets.accessKeyId,
    secretAccessKey: storage.secrets.secretAccessKey,
    now,
    expiresSeconds: ttlSeconds,
    headers,
  });
  return {
    method: "PUT",
    url: url.toString(),
    headers,
    expiresAt: addSeconds(now, ttlSeconds).toISOString(),
    needsCredential: false,
  };
}

export function attachment(filename: string) {
  const ascii = filename.replace(/[^\x20-\x7e]|["\\]/g, "_");
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(filename)}`;
}

export interface ReadTarget {
  url: string;
  expiresAt: string;
}

export function presignRead(
  deps: Pick<Deps, "now" | "config">,
  storage: ResolvedStorage,
  file: { id: string; vendorId: string; storageKey: string; filename: string },
  options: { ttlSeconds: number; downloadId: string },
): ReadTarget {
  const now = deps.now();
  const expiresAt = addSeconds(now, options.ttlSeconds);
  if (storage.kind === "s3") {
    const url = presignS3Url({
      method: "GET",
      endpoint: endpointOf(storage.config),
      region: storage.config.region,
      bucket: storage.config.bucket,
      key: objectKey(storage.config, file.storageKey),
      accessKeyId: storage.secrets.accessKeyId,
      secretAccessKey: storage.secrets.secretAccessKey,
      now,
      expiresSeconds: options.ttlSeconds,
      query: { "response-content-disposition": attachment(file.filename) },
    });
    return { url: url.toString(), expiresAt: expiresAt.toISOString() };
  }
  return {
    url: signLocalUrl(deps.config.MARQUEKEY_KEK, deps.config.MARQUEKEY_PUBLIC_URL, {
      fileId: file.id,
      vendorId: file.vendorId,
      downloadId: options.downloadId,
      expiresAt,
    }),
    expiresAt: expiresAt.toISOString(),
  };
}

export interface LocalUrlClaims {
  fileId: string;
  vendorId: string;
  downloadId: string;
  expiresAt: Date;
}

function localSecret(kekBase64: string) {
  return createHmac("sha256", Buffer.from(kekBase64, "base64")).update(LOCAL_URL_LABEL).digest();
}

function localSignature(kekBase64: string, claims: LocalUrlClaims) {
  return createHmac("sha256", localSecret(kekBase64))
    .update(
      [claims.fileId, claims.vendorId, String(Math.floor(claims.expiresAt.getTime() / 1000)), claims.downloadId].join(
        "\n",
      ),
    )
    .digest("hex");
}

export function signLocalUrl(kekBase64: string, publicUrl: string, claims: LocalUrlClaims): string {
  const url = new URL(`/v1/artifact-files/${encodeURIComponent(claims.fileId)}/content`, publicUrl);
  url.searchParams.set("v", claims.vendorId);
  url.searchParams.set("exp", String(Math.floor(claims.expiresAt.getTime() / 1000)));
  url.searchParams.set("dl", claims.downloadId);
  url.searchParams.set("sig", localSignature(kekBase64, claims));
  return url.toString();
}

export function verifyLocalUrl(
  kekBase64: string,
  claims: { fileId: string; vendorId: string; downloadId: string; exp: string; sig: string },
  now: Date,
): boolean {
  const seconds = Number(claims.exp);
  if (!Number.isInteger(seconds) || seconds * 1000 <= now.getTime()) {
    return false;
  }
  const expected = Buffer.from(
    localSignature(kekBase64, {
      fileId: claims.fileId,
      vendorId: claims.vendorId,
      downloadId: claims.downloadId,
      expiresAt: new Date(seconds * 1000),
    }),
  );
  const received = Buffer.from(claims.sig);
  return expected.length === received.length && timingSafeEqual(expected, received);
}

export function vendorArtifactDirectory(deps: Pick<Deps, "artifacts">, vendorId: string): string {
  if (!VENDOR_ID_PATTERN.test(vendorId)) {
    throw new Error("the storage key is not valid");
  }
  return join(deps.artifacts.directory, vendorId);
}

export function localPath(deps: Pick<Deps, "artifacts">, vendorId: string, key: string): string {
  if (!KEY_PATTERN.test(key)) {
    throw new Error("the storage key is not valid");
  }
  return join(vendorArtifactDirectory(deps, vendorId), ...key.split("/"));
}

export interface WrittenFile {
  size: number;
  sha256: string;
}

async function writeHashed(target: string, source: ReadableStream<Uint8Array>, maxBytes: number): Promise<WrittenFile> {
  const partial = `${target}.${randomBytes(6).toString("hex")}.partial`;
  await mkdir(dirname(target), { recursive: true });
  const hash = createHash("sha256");
  let size = 0;
  const counter = new Transform({
    transform(chunk: Buffer, _encoding, done) {
      size += chunk.length;
      if (size > maxBytes) {
        done(new AppError("artifact_too_large", defineMessage("the file is larger than the instance allows")));
        return;
      }
      hash.update(chunk);
      done(null, chunk);
    },
  });
  try {
    await pipeline(source as unknown as AsyncIterable<Buffer>, counter, createWriteStream(partial, { flags: "wx" }));
    await rename(partial, target);
  } catch (error) {
    await rm(partial, { force: true });
    throw error;
  }
  return { size, sha256: hash.digest("hex") };
}

export async function writeLocal(
  deps: Pick<Deps, "artifacts">,
  vendorId: string,
  key: string,
  source: ReadableStream<Uint8Array>,
  maxBytes: number,
): Promise<WrittenFile> {
  return writeHashed(localPath(deps, vendorId, key), source, maxBytes);
}

export async function spoolUpload(
  deps: Pick<Deps, "artifacts">,
  vendorId: string,
  source: ReadableStream<Uint8Array>,
  maxBytes: number,
): Promise<WrittenFile & { path: string }> {
  const path = join(vendorArtifactDirectory(deps, vendorId), SPOOL_FOLDER, randomBytes(12).toString("hex"));
  return { ...(await writeHashed(path, source, maxBytes)), path };
}

export async function putSpooled(
  deps: Deps,
  db: Executor,
  storage: Extract<ResolvedStorage, { kind: "s3" }>,
  key: string,
  path: string,
): Promise<void> {
  await (await openObjectStore(deps, db, storage)).put(key, path);
}

export async function statLocal(deps: Pick<Deps, "artifacts">, vendorId: string, key: string) {
  const info = await stat(localPath(deps, vendorId, key)).catch(() => null);
  return info?.isFile() ? { size: info.size } : null;
}

export function openLocal(deps: Pick<Deps, "artifacts">, vendorId: string, key: string) {
  return fileStream(localPath(deps, vendorId, key));
}

export async function readLocal(deps: Pick<Deps, "artifacts">, vendorId: string, key: string) {
  return readFile(localPath(deps, vendorId, key));
}

export async function removeLocal(deps: Pick<Deps, "artifacts">, vendorId: string, key: string) {
  await rm(localPath(deps, vendorId, key), { force: true });
}

export async function objectExists(
  deps: Deps,
  db: Executor,
  storage: ResolvedStorage,
  vendorId: string,
  key: string,
): Promise<{ size: number } | null> {
  if (storage.kind === "local") {
    return statLocal(deps, vendorId, key);
  }
  const store = await openObjectStore(deps, db, storage);
  const found = (await store.list(key)).find((entry) => entry.key === key);
  return found ? { size: found.sizeBytes } : null;
}

export async function removeObject(
  deps: Deps,
  db: Executor,
  storage: ResolvedStorage,
  vendorId: string,
  key: string,
): Promise<void> {
  if (storage.kind === "local") {
    await removeLocal(deps, vendorId, key);
    return;
  }
  await (await openObjectStore(deps, db, storage)).remove(key);
}

export async function removeStoredFile(
  deps: Deps,
  db: Executor,
  file: { vendorId: string; storage: string; storageKey: string },
): Promise<void> {
  if (file.storage === "local") {
    await removeLocal(deps, file.vendorId, file.storageKey);
    return;
  }
  const storage = await resolveStorage(deps, db, file.vendorId);
  assertUsable(storage);
  await removeObject(deps, db, storage, file.vendorId, file.storageKey);
}
