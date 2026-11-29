import { z } from "@hono/zod-openapi";
import { STORE_SOCIAL_PROVIDERS } from "@marquekey/db/store-users";
import { defineMessage } from "@marquekey/i18n";
import type { Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { PUBLIC } from "../infra/authz.ts";
import type { App, AppEnv } from "../infra/context.ts";
import { AppError } from "../infra/errors.ts";
import { apiSiteOf, publicSiteRoots, siteHostOf } from "../infra/host-routing.ts";
import { body, defineRoute, json, problemResponses, StatusResponse } from "../infra/http.ts";
import { enabledProviders, STORE_CALLBACK_PATH } from "../store-social-providers/store-social-providers.service.ts";
import { completeSocialSignIn, STATE_COOKIE, startSocialSignIn } from "./store-accounts.oauth.ts";
import { accountView, completeAccount, redeemMagicLink, requestMagicLink } from "./store-accounts.service.ts";
import {
  assertStoreOrigin,
  endStoreSession,
  type RequestMeta,
  requireStoreCustomer,
  type StoreHost,
  sessionCookieName,
  storeAccessOf,
  storeHostOf,
} from "./store-accounts.session.ts";

const StoreAccount = z
  .object({
    id: z.string(),
    email: z.string(),
    name: z.string().nullable(),
    locale: z.string(),
    contacts: z.array(
      z.object({
        contactId: z.string(),
        customerId: z.string(),
        customerName: z.string(),
        portalRole: z.enum(["viewer", "manager"]),
      }),
    ),
    needsProfile: z.boolean(),
  })
  .openapi("StoreAccount");

const ProviderParam = z.object({ provider: z.enum(STORE_SOCIAL_PROVIDERS) });

const magicLink = defineRoute({
  method: "post",
  path: "/v1/store/auth/magic-link",
  operationId: "storeAuth.magicLink",
  policy: PUBLIC,
  request: body(
    z
      .strictObject({ email: z.string().trim().email().max(320) })
      .openapi("StoreMagicLinkInput", { example: { email: "buyer@marquekey.com" } }),
  ),
  responses: { 200: json(StatusResponse), ...problemResponses },
});

const verify = defineRoute({
  method: "post",
  path: "/v1/store/auth/magic-link/verify",
  operationId: "storeAuth.verify",
  policy: PUBLIC,
  secrets: ["token"],
  request: body(
    z.strictObject({ token: z.string().min(16).max(200) }).openapi("StoreMagicLinkVerifyInput", {
      example: { token: "mk_ml_7Qx2Lr9vT4mWc8pZ1nB5sY3kJ6hF0dGaE2uR9iO4tLw" },
    }),
  ),
  responses: { 200: json(StoreAccount), ...problemResponses },
});

const options = defineRoute({
  method: "get",
  path: "/v1/store/auth/options",
  operationId: "storeAuth.options",
  policy: PUBLIC,
  responses: {
    200: json(z.object({ socialProviders: z.array(z.enum(STORE_SOCIAL_PROVIDERS)) }).openapi("StoreAuthOptions")),
    ...problemResponses,
  },
});

const signIn = defineRoute({
  method: "get",
  path: "/v1/store/auth/sign-in/{provider}",
  operationId: "storeAuth.signIn",
  policy: PUBLIC,
  request: { params: ProviderParam },
  responses: { 302: { description: "To the sign-in page of the provider" }, ...problemResponses },
});

const callback = defineRoute({
  method: "get",
  path: `${STORE_CALLBACK_PATH}/{provider}`,
  operationId: "storeAuth.callback",
  policy: PUBLIC,
  request: {
    params: ProviderParam,
    query: z.object({
      code: z.string().max(2000).optional(),
      state: z.string().max(200).optional(),
    }),
  },
  responses: { 302: { description: "Back to the store" }, ...problemResponses },
});

const logout = defineRoute({
  method: "post",
  path: "/v1/store/auth/logout",
  operationId: "storeAuth.logout",
  policy: PUBLIC,
  responses: { 200: json(StatusResponse), ...problemResponses },
});

const me = defineRoute({
  method: "get",
  path: "/v1/store/me",
  operationId: "storeAccount.get",
  policy: PUBLIC,
  responses: { 200: json(StoreAccount), ...problemResponses },
});

const complete = defineRoute({
  method: "patch",
  path: "/v1/store/me",
  operationId: "storeAccount.complete",
  policy: PUBLIC,
  request: body(
    z
      .strictObject({
        name: z.string().trim().min(1).max(200),
        companyName: z.string().trim().min(1).max(200).optional(),
      })
      .openapi("StoreAccountInput", { example: { name: "Ada Lovelace", companyName: "Analytical Engines" } }),
  ),
  responses: { 200: json(StoreAccount), ...problemResponses },
});

function hostOf(c: Context<AppEnv>): Promise<StoreHost> {
  return storeHostOf(c.var.deps, siteHostOf(c), storeAccessOf(c));
}

function metaOf(c: Context<AppEnv>): RequestMeta {
  return { ip: c.var.clientIp, userAgent: c.req.header("user-agent") ?? null };
}

function isSecure(c: Context<AppEnv>): boolean {
  return c.var.deps.config.MARQUEKEY_PUBLIC_URL.startsWith("https://");
}

function sessionCookie(c: Context<AppEnv>, host: StoreHost) {
  return getCookie(c, sessionCookieName(host.mode));
}

function sessionCookiePaths(c: Context<AppEnv>): string[] {
  const site = apiSiteOf(c);
  return site?.vendorSlug ? publicSiteRoots(site.mode, site.vendorSlug) : ["/"];
}

function isPublicSite(c: Context<AppEnv>): boolean {
  return Boolean(apiSiteOf(c)?.vendorSlug);
}

function hasSocialSignIn(c: Context<AppEnv>, host: StoreHost): boolean {
  return !isPublicSite(c) && host.resellerId === null;
}

function startSession(c: Context<AppEnv>, host: StoreHost, session: { cookie: string; maxAge: number }) {
  for (const path of sessionCookiePaths(c)) {
    setCookie(c, sessionCookieName(host.mode), session.cookie, {
      path,
      httpOnly: true,
      secure: isSecure(c),
      sameSite: "Lax",
      maxAge: session.maxAge,
    });
  }
}

function stateCookiePath(host: StoreHost): string {
  return `${host.prefix}${STORE_CALLBACK_PATH}`;
}

export function registerRoutes(app: App) {
  app.openapi(magicLink, async (c) => {
    const host = await hostOf(c);
    assertStoreOrigin(host, c.req.header("origin"));
    const input = { email: c.req.valid("json").email, locale: c.var.locale };
    return c.json(await requestMagicLink(c.var.deps, host, input, metaOf(c)), 200);
  });
  app.openapi(verify, async (c) => {
    const host = await hostOf(c);
    assertStoreOrigin(host, c.req.header("origin"));
    const { session, account } = await redeemMagicLink(
      c.var.deps,
      host,
      c.req.valid("json").token,
      metaOf(c),
      c.var.locale,
    );
    startSession(c, host, session);
    return c.json(account, 200);
  });
  app.openapi(options, async (c) => {
    const host = await hostOf(c);
    const socialProviders = hasSocialSignIn(c, host) ? await enabledProviders(c.var.deps, host.vendorId) : [];
    return c.json({ socialProviders }, 200);
  });
  app.openapi(signIn, async (c) => {
    const host = await hostOf(c);
    if (!hasSocialSignIn(c, host)) {
      throw new AppError("not_found", defineMessage("this sign-in method is not available"));
    }
    const started = await startSocialSignIn(c.var.deps, host, c.req.valid("param").provider, c.var.clientIp);
    setCookie(c, STATE_COOKIE, started.cookie, {
      path: stateCookiePath(host),
      httpOnly: true,
      secure: isSecure(c),
      sameSite: "Lax",
      maxAge: started.maxAge,
    });
    return c.redirect(started.url, 302);
  });
  app.openapi(callback, async (c) => {
    const host = await hostOf(c);
    const { code, state } = c.req.valid("query");
    const cookie = getCookie(c, STATE_COOKIE);
    deleteCookie(c, STATE_COOKIE, { path: stateCookiePath(host), secure: isSecure(c) });
    try {
      const { session } = await completeSocialSignIn(
        c.var.deps,
        host,
        c.req.valid("param").provider,
        { code, state, cookie, locale: c.var.locale },
        metaOf(c),
      );
      startSession(c, host, session);
      return c.redirect(`${host.landing}/sign-in?signed-in=1`, 302);
    } catch (error) {
      if (error instanceof AppError) {
        return c.redirect(`${host.landing}/sign-in?error=${error.code}`, 302);
      }
      throw error;
    }
  });
  app.openapi(logout, async (c) => {
    const host = await hostOf(c);
    assertStoreOrigin(host, c.req.header("origin"));
    await endStoreSession(c.var.deps, host, sessionCookie(c, host));
    for (const path of sessionCookiePaths(c)) {
      deleteCookie(c, sessionCookieName(host.mode), { path, secure: isSecure(c) });
    }
    return c.json({ status: true as const }, 200);
  });
  app.openapi(me, async (c) => {
    const host = await hostOf(c);
    const customer = await requireStoreCustomer(c.var.deps, host, sessionCookie(c, host));
    return c.json(await accountView(c.var.deps.db, host, customer), 200);
  });
  app.openapi(complete, async (c) => {
    const host = await hostOf(c);
    assertStoreOrigin(host, c.req.header("origin"));
    const customer = await requireStoreCustomer(c.var.deps, host, sessionCookie(c, host));
    return c.json(await completeAccount(c.var.deps, host, customer, c.req.valid("json")), 200);
  });
}
