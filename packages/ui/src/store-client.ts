import { i18n } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { ApiError, isGatewayFailure, type Problem } from "./api-error.ts";

type Method = "GET" | "POST" | "PATCH";

const SALE_STOPPED_CODES = ["vendor_suspended", "checkout_unavailable"];

export interface StoreClientOptions {
  apiPath: (path: string) => string;
  isTest: () => boolean;
  surface?: "portal";
}

export function createStoreClient(options: StoreClientOptions) {
  async function send(method: Method, path: string, body?: unknown): Promise<Response> {
    const headers: Record<string, string> = {};
    if (options.isTest()) {
      headers["x-store-mode"] = "test";
    }
    if (options.surface) {
      headers["x-store-surface"] = options.surface;
    }
    if (body !== undefined) {
      headers["content-type"] = "application/json";
    }
    const response = await fetch(options.apiPath(path), {
      method,
      credentials: "same-origin",
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    }).catch((cause: unknown) => {
      throw new ApiError(0, {
        code: "network_error",
        detail: cause instanceof Error ? cause.message : String(cause),
        message: i18n._(msg`We could not reach the server. Check your connection and try again.`),
      });
    });
    if (!response.ok) {
      const data: unknown = await response.json().catch(() => ({}));
      const problem: Problem = typeof data === "object" && data !== null ? (data as Problem) : {};
      const status = response.status;
      if (isGatewayFailure(status, problem)) {
        throw new ApiError(0, {
          code: "network_error",
          message: i18n._(msg`We could not reach the server. Check your connection and try again.`),
        });
      }
      const fallback =
        problem.message === undefined && problem.detail === undefined
          ? { message: i18n._(msg`The request failed (status ${status}). Try again in a moment.`) }
          : {};
      const stopped = SALE_STOPPED_CODES.includes(problem.code ?? "")
        ? { message: i18n._(msg`Not available right now`) }
        : {};
      throw new ApiError(status, { status, ...fallback, ...problem, ...stopped });
    }
    return response;
  }

  async function api<T>(method: Method, path: string, body?: unknown): Promise<T> {
    return (await (await send(method, path, body)).json().catch(() => ({}))) as T;
  }

  async function apiText(method: Method, path: string): Promise<string> {
    return (await send(method, path)).text();
  }

  return { api, apiText };
}

export function hasCode(error: unknown, code: string): boolean {
  return error instanceof ApiError && error.code === code;
}

export function hasStatus(error: unknown, status: number): boolean {
  return error instanceof ApiError && error.status === status;
}
