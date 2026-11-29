import {
  type CreatedRequest,
  createDeactivationRequest,
  createRefreshRequest,
  type RequestKey,
} from "@marquekey/format/sign";
import type { Reply } from "./http.ts";
import type { SignedTarget } from "./pending.ts";
import type { SavedState } from "./state.ts";

export const RELAY_ROUTES = ["refresh", "heartbeat", "deactivate"] as const;
export const REQUEST_EXPIRED_REASON = "request_expired";

export type RelayRoute = (typeof RELAY_ROUTES)[number];

export interface RelayRequest {
  route: RelayRoute;
  usage?: Record<string, number> | undefined;
}

export function isRelayRoute(path: string): path is RelayRoute {
  return (RELAY_ROUTES as readonly string[]).includes(path);
}

export function isRelayReply(reply: Reply): boolean {
  try {
    return (JSON.parse(reply.text) as { relay?: unknown } | null)?.relay === true;
  } catch {
    return false;
  }
}

const FINGERPRINT = /^[A-Za-z0-9_-]{43}$/;

export function relayedRequestOf(reply: Reply): string | undefined {
  try {
    const body = JSON.parse(reply.text) as { relay?: unknown; req?: unknown } | null;
    return body?.relay === true && typeof body.req === "string" && FINGERPRINT.test(body.req) ? body.req : undefined;
  } catch {
    return undefined;
  }
}

export function relayOf(saved: SavedState, configured: string | undefined): string | undefined {
  const server = saved.server ?? configured;
  return saved.relay !== undefined && saved.relay === server ? server : undefined;
}

export function withRelay(saved: SavedState, server: string, isRelay: boolean): SavedState | null {
  if (isRelay) {
    return saved.relay === server ? null : { ...saved, relay: server };
  }
  if (saved.relay !== server) {
    return null;
  }
  const { relay: _dropped, ...rest } = saved;
  return rest;
}

export function createRelayRequest(
  key: RequestKey,
  context: { product: string; now: number; target: SignedTarget; version?: string },
  request: RelayRequest,
): Promise<CreatedRequest> {
  const { product, now, target, version } = context;
  const { sub, epoch } = target;
  const base = { key, product, now, sub, epoch };
  if (request.route === "deactivate") {
    return createDeactivationRequest(base);
  }
  const { usage = {} } = request;
  const report = {
    ...(version === undefined ? {} : { version }),
    ...(Object.keys(usage).length > 0 ? { usage } : {}),
  };
  return createRefreshRequest({ ...base, takeover: false, ...report });
}
