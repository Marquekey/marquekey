import type { Context } from "hono";
import { getConnInfo } from "hono/bun";
import { withClientIp } from "../client-ip.ts";

export const RUNTIME = `bun ${Bun.version}`;

export const clientAddress = (c: Context) => getConnInfo(c).remote.address;

export function serveHttp(
  fetch: (request: Request) => Response | Promise<Response>,
  options: { port: number; hostname?: string; trustedProxyHops: number },
) {
  const server = Bun.serve({
    port: options.port,
    hostname: options.hostname,
    fetch: (request, bun) => fetch(withClientIp(request, bun.requestIP(request)?.address, options.trustedProxyHops)),
  });
  return { port: server.port ?? options.port, stop: () => server.stop() };
}
