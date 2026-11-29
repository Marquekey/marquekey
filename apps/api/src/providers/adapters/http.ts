import type { z } from "zod";
import type { OutboundHttp } from "../../infra/outbound-http.ts";
import { ProviderApiError } from "../../infra/providers.ts";

export interface ApiRequest {
  method: "GET" | "POST" | "PATCH" | "DELETE";
  url: string;
  headers: Record<string, string>;
  body?: unknown;
}

export async function send(outbound: OutboundHttp, request: ApiRequest): Promise<{ status: number; body: unknown }> {
  const response = await outbound
    .fetch(request.url, {
      method: request.method,
      headers: request.headers,
      body: request.body === undefined ? undefined : JSON.stringify(request.body),
      redirect: "manual",
    })
    .catch((error: unknown) => {
      throw new ProviderApiError(0, error instanceof Error ? error.message : "the provider is unreachable");
    });
  const body: unknown = await response.json().catch(() => null);
  return { status: response.status, body };
}

export async function call<T extends z.ZodType>(
  outbound: OutboundHttp,
  schema: T,
  request: ApiRequest,
): Promise<z.infer<T>> {
  const { status, body } = await send(outbound, request);
  if (status >= 400) {
    throw new ProviderApiError(status, `the provider answered ${status}`);
  }
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    throw new ProviderApiError(502, "the provider answered an unexpected body");
  }
  return parsed.data;
}

export async function callOrNull<T extends z.ZodType>(
  outbound: OutboundHttp,
  schema: T,
  request: ApiRequest,
): Promise<z.infer<T> | null> {
  try {
    return await call(outbound, schema, request);
  } catch (error) {
    if (error instanceof ProviderApiError && error.status === 404) {
      return null;
    }
    throw error;
  }
}

export async function discard(outbound: OutboundHttp, request: ApiRequest): Promise<void> {
  const { status } = await send(outbound, request);
  if (status >= 400 && status !== 404) {
    throw new ProviderApiError(status, `the provider answered ${status}`);
  }
}

export function dateOf(value: string | null | undefined): Date | null {
  if (value === null || value === undefined) {
    return null;
  }
  const at = new Date(value);
  return Number.isNaN(at.getTime()) ? null : at;
}
