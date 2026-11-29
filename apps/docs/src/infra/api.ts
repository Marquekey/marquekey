import type { z } from "zod";

export const DOCS_BASE = import.meta.env.BASE_URL;

export class HttpStatusError extends Error {
  readonly status: number;

  constructor(path: string, status: number) {
    super(`${path} answered ${status}`);
    this.status = status;
  }
}

export async function fetchJson<T>(path: string, schema: z.ZodType<T>): Promise<T> {
  const response = await fetch(`${DOCS_BASE}${path}`, { headers: { accept: "application/json" } });
  if (!response.ok) {
    throw new HttpStatusError(path, response.status);
  }
  return schema.parse(await response.json());
}

export async function fetchJsonOrNull<T>(path: string, schema: z.ZodType<T>): Promise<T | null> {
  try {
    return await fetchJson(path, schema);
  } catch (error) {
    if (error instanceof HttpStatusError && error.status === 404) {
      return null;
    }
    throw error;
  }
}
