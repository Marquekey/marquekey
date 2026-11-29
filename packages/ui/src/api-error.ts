export interface Problem {
  status?: number;
  code?: string;
  detail?: string;
  message?: string;
  [key: string]: unknown;
}

export class ApiError extends Error {
  readonly status: number;
  readonly problem: Problem;

  constructor(status: number, problem: Problem) {
    super(problem.message ?? problem.detail ?? `Request failed with status ${status}`);
    this.name = "ApiError";
    this.status = status;
    this.problem = problem;
  }

  get hasNoText(): boolean {
    return this.problem.message === undefined && this.problem.detail === undefined;
  }

  get retryAfterSeconds(): number | undefined {
    const value = this.problem.retryAfter;
    return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined;
  }

  get code(): string | undefined {
    return this.problem.code;
  }
}

function networkError(): ApiError {
  return new ApiError(0, { code: "network_error" });
}

const GATEWAY_STATUSES = [502, 503, 504];

export function isGatewayFailure(status: number, problem: Problem): boolean {
  return GATEWAY_STATUSES.includes(status) && typeof problem.code !== "string";
}

export function failureOf(status: number, problem: Problem): ApiError {
  return isGatewayFailure(status, problem) ? networkError() : new ApiError(status, { status, ...problem });
}

function problemOf(status: number, body: unknown): ApiError {
  const problem: Problem = typeof body === "object" && body !== null ? (body as Problem) : {};
  if (isGatewayFailure(status, problem)) {
    return networkError();
  }
  if (problem.code === "panel_moved") {
    window.location.assign("/");
  }
  return new ApiError(status, { status, ...problem });
}

export async function authRequest<T>(method: "GET" | "POST", path: string, body?: unknown): Promise<T> {
  const data = await sendJson<T>(method, `/v1/auth${path}`, body);
  if ((data as Problem | undefined)?.code === "panel_moved") {
    throw problemOf(200, data);
  }
  return data;
}

export function fieldMessageOf(error: unknown, setting: string): string | undefined {
  if (error instanceof ApiError && error.problem.setting === setting) {
    const prefix = /^[^:\s]+: /.exec(error.message)?.[0];
    if (prefix === undefined) {
      return error.message;
    }
    return error.message
      .split("; ")
      .map((part) => (part.startsWith(prefix) ? part.slice(prefix.length) : part))
      .join("; ");
  }
  return undefined;
}

async function send<T>(path: string, init: RequestInit): Promise<T> {
  const response = await fetch(path, { ...init, credentials: "same-origin" }).catch(() => {
    throw networkError();
  });
  const data: unknown = response.status === 204 ? undefined : await response.json().catch(() => ({}));
  if (!response.ok) {
    const header = Number(response.headers.get("retry-after"));
    const body = typeof data === "object" && data !== null ? (data as Problem) : {};
    throw problemOf(
      response.status,
      header > 0 && body.retryAfter === undefined ? { ...body, retryAfter: header } : data,
    );
  }
  return data as T;
}

export function sendJson<T>(
  method: "GET" | "PUT" | "POST" | "PATCH" | "DELETE",
  path: string,
  body?: unknown,
): Promise<T> {
  return send<T>(path, {
    method,
    headers: body === undefined ? {} : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

export function sendFile<T>(method: "PUT" | "POST", path: string, file: Blob): Promise<T> {
  return send<T>(path, { method, headers: { "content-type": "application/octet-stream" }, body: file });
}

export function isSessionExpired(error: unknown): boolean {
  return error instanceof ApiError && error.status === 401 && (error.code ?? "unauthenticated") === "unauthenticated";
}
