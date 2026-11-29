import { AsyncLocalStorage } from "node:async_hooks";
import { newId } from "@marquekey/platform/ids";
import type { MiddlewareHandler } from "hono";
import { clientIp, truncatedIp } from "./client-ip.ts";
import type { AppEnv } from "./context.ts";

export const REQUEST_ID_HEADER = "Request-Id";

const storage = new AsyncLocalStorage<{ requestId: string; ipTruncated: string | null }>();

export function currentRequestId(): string | null {
  return storage.getStore()?.requestId ?? null;
}

export function currentRequestIpTruncated(): string | null {
  return storage.getStore()?.ipTruncated ?? null;
}

export const requestId: MiddlewareHandler<AppEnv> = async (c, next) => {
  const id = newId("req_", c.var.deps.now());
  c.set("requestId", id);
  await storage.run({ requestId: id, ipTruncated: truncatedIp(clientIp(c.req.raw.headers)) }, next);
  c.header(REQUEST_ID_HEADER, id);
};
