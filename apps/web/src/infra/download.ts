import { ApiError, failureOf, type Problem } from "@marquekey/ui/api-error.ts";
import { currentMode } from "./mode.ts";

const REVOKE_AFTER_MS = 1_000;

function saveBlob(fileName: string, blob: Blob) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = fileName;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), REVOKE_AFTER_MS);
}

export function downloadFile(fileName: string, content: string, type: string) {
  saveBlob(fileName, new Blob([content], { type }));
}

export async function fetchFile(path: string): Promise<Response> {
  const response = await fetch(path, {
    credentials: "same-origin",
    headers: { "marquekey-mode": currentMode() },
  }).catch(() => {
    throw new ApiError(0, { code: "network_error" });
  });
  if (!response.ok) {
    const data: unknown = await response.json().catch(() => ({}));
    const problem: Problem = typeof data === "object" && data !== null ? (data as Problem) : {};
    throw failureOf(response.status, problem);
  }
  return response;
}

export async function downloadFrom(path: string, fileName: string): Promise<void> {
  const response = await fetchFile(path);
  saveBlob(fileName, await response.blob());
}
