import { ApiError, failureOf, type Problem } from "@marquekey/ui/api-error.ts";
import { api } from "../infra/api.ts";
import { currentMode } from "../infra/mode.ts";
import { type ArtifactFile, sha256Of, type UploadTarget } from "./artifacts.queries.ts";

export interface UploadOptions {
  maxBytes: number | null;
  signal?: AbortSignal;
}

export function exceedsLimit(file: Pick<File, "size">, maxBytes: number | null): boolean {
  return maxBytes !== null && file.size > maxBytes;
}

export async function uploadArtifactFile(
  artifactId: string,
  platform: string,
  file: File,
  options: UploadOptions = { maxBytes: null },
): Promise<ArtifactFile> {
  if (exceedsLimit(file, options.maxBytes)) {
    throw new ApiError(413, { status: 413, code: "artifact_too_large", maxBytes: options.maxBytes });
  }
  const sha256 = await sha256Of(file);
  const created = await api<ArtifactFile & { upload: UploadTarget }>("POST", `/v1/artifacts/${artifactId}/files`, {
    platform,
    filename: file.name,
    contentType: file.type || "application/octet-stream",
    size: file.size,
    sha256,
  });
  const { upload: _presigned, ...stored } = created;
  const target = `/v1/artifacts/${encodeURIComponent(artifactId)}/files/${encodeURIComponent(stored.id)}/content`;
  const response = await fetch(target, {
    method: "PUT",
    credentials: "same-origin",
    headers: { "marquekey-mode": currentMode(), "content-type": "application/octet-stream" },
    body: file,
    ...(options.signal ? { signal: options.signal } : {}),
  }).catch((error: unknown) => {
    if (options.signal?.aborted) {
      throw error;
    }
    throw new ApiError(0, { code: "network_error" });
  });
  if (!response.ok) {
    const problem: Problem = await response.json().catch(() => ({}));
    throw failureOf(response.status, problem);
  }
  return stored;
}
