import { ApiError, failureOf, isGatewayFailure, type Problem } from "@marquekey/ui/api-error.ts";
import { currentMode } from "./mode.ts";

type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

const UNANSWERED_KEYS_MAX = 50;

const unansweredKeys = new Map<string, string>();

function idempotencyKeyFor(request: string): string {
  return unansweredKeys.get(request) ?? crypto.randomUUID();
}

function rememberUnanswered(request: string, key: string) {
  unansweredKeys.delete(request);
  unansweredKeys.set(request, key);
  if (unansweredKeys.size > UNANSWERED_KEYS_MAX) {
    const oldest = unansweredKeys.keys().next().value;
    if (oldest !== undefined) {
      unansweredKeys.delete(oldest);
    }
  }
}

export async function api<T>(
  method: Method,
  path: string,
  body?: unknown,
  extraHeaders?: Record<string, string>,
): Promise<T> {
  const isForm = body instanceof FormData;
  const mode = currentMode();
  const json = body === undefined || isForm ? undefined : JSON.stringify(body);
  const request = method === "POST" && !isForm ? JSON.stringify([mode, path, json ?? null]) : undefined;
  const key = request === undefined ? undefined : idempotencyKeyFor(request);
  const headers: Record<string, string> = {
    "marquekey-mode": mode,
    ...(key === undefined ? {} : { "idempotency-key": key }),
    ...extraHeaders,
  };
  if (json !== undefined) {
    headers["content-type"] = "application/json";
  }
  const keepKeyForRetry = () => {
    if (request !== undefined && key !== undefined && headers["idempotency-key"] === key) {
      rememberUnanswered(request, key);
    }
  };
  const response = await fetch(path, {
    method,
    credentials: "same-origin",
    headers,
    body: isForm ? body : json,
  }).catch(() => {
    keepKeyForRetry();
    throw new ApiError(0, { code: "network_error" });
  });
  const data: unknown = response.status === 204 ? undefined : await response.json().catch(() => ({}));
  const problem: Problem = typeof data === "object" && data !== null ? (data as Problem) : {};
  if (!response.ok && isGatewayFailure(response.status, problem)) {
    keepKeyForRetry();
  } else if (request !== undefined) {
    unansweredKeys.delete(request);
  }
  if (!response.ok) {
    throw failureOf(response.status, problem);
  }
  return data as T;
}

export async function apiText(path: string): Promise<string> {
  const response = await fetch(path, {
    credentials: "same-origin",
    headers: { "marquekey-mode": currentMode() },
  }).catch(() => {
    throw new ApiError(0, { code: "network_error" });
  });
  if (!response.ok) {
    const problem = (await response.json().catch(() => ({}))) as Problem;
    throw failureOf(response.status, problem);
  }
  return response.text();
}

export function hasCode(error: unknown, code: string): boolean {
  return error instanceof ApiError && error.code === code;
}
