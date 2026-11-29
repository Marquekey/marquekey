import type { ArtifactFile, ArtifactManifestClaims } from "@marquekey/format/verify";
import type { z } from "zod";
import { contracts } from "./contracts.ts";
import type { VerifiedManifest } from "./document.ts";
import { expiredCode, InvalidDocumentError, invalidConfig, MarquekeyError, sdkError } from "./errors.ts";
import { type Destination, networkError, parsedWith, type Reply, serverError } from "./http.ts";
import { absoluteOf, hasFileSystem, syncDirectory, temporaryPathOf } from "./storage.ts";

type ArtifactRelease = z.infer<ReturnType<typeof contracts>["artifactReleaseSchema"]>;

export interface AcceptedRelease {
  bundle: string;
  fileIds: ReadonlyMap<string, string>;
}

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

export function channelToAsk(pinned: string | undefined, asked: string | undefined): string | undefined {
  if (pinned !== undefined && asked !== undefined && asked !== pinned) {
    throw invalidConfig("channel");
  }
  return pinned ?? asked;
}

export function latestPath(slug: string, channel: string | undefined): string {
  const query = new URLSearchParams({ ...(channel === undefined ? {} : { channel }), slug });
  return `artifacts/latest?${query}`;
}

export function readRelease(reply: Reply): ArtifactRelease {
  return parsedWith(contracts().artifactReleaseSchema, reply);
}

export function isStale(error: unknown): boolean {
  return error instanceof InvalidDocumentError && error.cause === "stale_document";
}

export function manifestFailure(verified: VerifiedManifest): MarquekeyError | null {
  const { expired, claims } = verified;
  if (expired === null) {
    return null;
  }
  const date = new Date(claims.exp * 1000).toISOString();
  const isDated = expired === "document_expired" || expired === "issuer_expired";
  return isDated ? sdkError("artifact_manifest_expired", { date }) : sdkError(expiredCode(expired), { date });
}

export function acceptedRelease(
  release: ArtifactRelease,
  verified: VerifiedManifest,
  asked: { slug: string; channel: string | undefined },
): AcceptedRelease {
  const { claims } = verified;
  const failure = manifestFailure(verified);
  if (failure !== null) {
    throw failure;
  }
  if (claims.name !== asked.slug || (asked.channel !== undefined && claims.channel !== asked.channel)) {
    throw new InvalidDocumentError("stale_document");
  }
  const fileIds = new Map(release.files.map((file) => [file.path, file.fileId]));
  if (claims.files.some((file) => !fileIds.has(file.path))) {
    throw serverError(200);
  }
  return { bundle: release.manifest, fileIds };
}

export function fileToInstall(
  release: AcceptedRelease,
  claims: ArtifactManifestClaims,
  file: string,
): { entry: ArtifactFile; fileId: string } {
  const entry = claims.files.find((candidate) => candidate.path === file);
  const fileId = release.fileIds.get(file);
  if (entry === undefined || fileId === undefined) {
    throw invalidConfig("file");
  }
  return { entry, fileId };
}

function isDownloadUrl(text: string): boolean {
  if (!URL.canParse(text)) {
    return false;
  }
  const { protocol, hostname } = new URL(text);
  return protocol === "https:" || (protocol === "http:" && LOOPBACK_HOSTS.has(hostname));
}

export function readDownload(reply: Reply): string {
  const { url } = parsedWith(contracts().artifactDownloadResponseSchema, reply);
  if (!isDownloadUrl(url)) {
    throw serverError(reply.status);
  }
  return url;
}

function codeOf(error: unknown): unknown {
  return (error as { code?: unknown } | null)?.code;
}

async function ensureDirectories(base: string, path: string): Promise<void> {
  const { lstat, mkdir } = await import("node:fs/promises");
  await mkdir(base, { recursive: true });
  let current = base;
  for (const segment of path.split("/").slice(0, -1)) {
    current = `${current}/${segment}`;
    const found = await lstat(current).catch((error: unknown) => {
      if (codeOf(error) === "ENOENT") {
        return null;
      }
      throw error;
    });
    if (found === null) {
      await mkdir(current);
    } else if (!found.isDirectory()) {
      throw invalidConfig("to");
    }
  }
}

function integrityFailed(): MarquekeyError {
  return sdkError("artifact_integrity_failed");
}

async function openTransfer(url: string, destination: Destination, signal: AbortSignal): Promise<Response> {
  const response = await fetch(url, { redirect: "manual", signal }).catch(() => {
    throw networkError(destination);
  });
  if (response.status !== 200) {
    await response.body?.cancel();
    throw serverError(response.status);
  }
  return response;
}

interface Sink {
  write(chunk: Uint8Array): Promise<void>;
}

async function transfer(
  input: { url: string; entry: ArtifactFile },
  destination: Destination,
  sink: Sink,
): Promise<void> {
  const { size, sha256 } = input.entry;
  const controller = new AbortController();
  let timer = setTimeout(() => controller.abort(), destination.timeoutMs);
  const rearm = () => {
    clearTimeout(timer);
    timer = setTimeout(() => controller.abort(), destination.timeoutMs);
  };
  try {
    const response = await openTransfer(input.url, destination, controller.signal);
    if (Number(response.headers.get("content-length") ?? "0") > size) {
      await response.body?.cancel();
      throw integrityFailed();
    }
    const { createHash } = await import("node:crypto");
    const reader = response.body?.getReader();
    const hash = createHash("sha256");
    let received = 0;
    const read = async () =>
      reader?.read().catch(() => {
        throw networkError(destination);
      });
    for (let next = await read(); next !== undefined && !next.done; next = await read()) {
      rearm();
      received += next.value.byteLength;
      if (received > size) {
        await reader?.cancel();
        throw integrityFailed();
      }
      hash.update(next.value);
      await sink.write(next.value);
    }
    if (received !== size || hash.digest("hex") !== sha256) {
      throw integrityFailed();
    }
  } finally {
    clearTimeout(timer);
  }
}

export async function installFile(
  input: { url: string; entry: ArtifactFile; to: string },
  destination: Destination,
): Promise<void> {
  if (typeof input.to !== "string" || input.to === "" || !hasFileSystem()) {
    throw invalidConfig("to");
  }
  const { open, rename, rm } = await import("node:fs/promises");
  const base = absoluteOf(input.to);
  const path = `${base}/${input.entry.path}`;
  const temporary = temporaryPathOf(path);
  try {
    await ensureDirectories(base, input.entry.path);
    const file = await open(temporary, "wx", 0o644);
    try {
      await transfer(input, destination, {
        write: async (chunk) => {
          await file.appendFile(chunk);
        },
      });
      await file.sync();
    } finally {
      await file.close();
    }
    await rename(temporary, path);
    await syncDirectory(path.slice(0, path.lastIndexOf("/")));
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => undefined);
    throw error instanceof MarquekeyError ? error : invalidConfig("to", error);
  }
}
