import type { LiveOrTest } from "@marquekey/contracts/primitives";
import type { Context } from "hono";
import { getCookie } from "hono/cookie";
import type { AppEnv } from "../infra/context.ts";
import { siteHostOf } from "../infra/host-routing.ts";
import { sessionCookieName, storeAccessOf } from "../store-accounts/store-accounts.session.ts";
import type { PortalRequest } from "./portal.service.ts";

export function portalRequest(c: Context<AppEnv>, write = false): PortalRequest {
  return {
    hostname: siteHostOf(c),
    access: storeAccessOf(c),
    cookieOf: (mode: LiveOrTest) => getCookie(c, sessionCookieName(mode)),
    ...(write ? { origin: c.req.header("origin") ?? "" } : {}),
  };
}
