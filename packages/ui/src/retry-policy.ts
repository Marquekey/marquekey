import { ApiError } from "./api-error.ts";

const NOT_RETRIED = new Set([401, 403, 404]);
const MAX_RETRIES = 3;

export function shouldRetry(failureCount: number, error: unknown): boolean {
  return !(error instanceof ApiError && NOT_RETRIED.has(error.status)) && failureCount < MAX_RETRIES;
}
