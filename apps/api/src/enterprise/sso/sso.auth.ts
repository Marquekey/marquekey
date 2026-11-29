import { defineMessage } from "@marquekey/i18n";
import type { GenericEndpointContext } from "better-auth";
import { createAuthEndpoint } from "better-auth/api";
import { setSessionCookie } from "better-auth/cookies";
import { z } from "zod";
import { clientIp } from "../../infra/client-ip.ts";
import type { Deps } from "../../infra/context.ts";
import { AppError } from "../../infra/errors.ts";
import { instanceSetting } from "../../infra/settings.ts";
import { resolveCookieSession } from "../../sessions/sessions.better-auth.ts";
import { endReplacedSession } from "../../sessions/sessions.service.ts";
import {
  completePendingLogin,
  completeSamlResponse,
  confirmSsoLink,
  finishOidcCallback,
  SSO_COOKIE,
  type SsoOutcome,
  SsoStartSchema,
  startSsoFlow,
} from "./sso.login.ts";

const FLOW_COOKIE = { httpOnly: true, secure: true, sameSite: "lax", path: "/" } as const;

async function browserSessionOf(deps: Deps, ctx: GenericEndpointContext) {
  return resolveCookieSession(deps, ctx.headers ?? new Headers());
}

async function flowSeconds(deps: Deps) {
  return (await instanceSetting(deps.db, "sso.requestMinutes")) * 60;
}

async function applyOutcome(deps: Deps, ctx: GenericEndpointContext, outcome: SsoOutcome) {
  if (outcome.session) {
    const created = await ctx.context.internalAdapter.createSession(outcome.session.userId, false, {
      authMethod: "sso",
      ssoConnectionId: outcome.session.connectionId,
      idpMfa: outcome.session.idpMfa,
      vendorId: outcome.session.vendorId,
    });
    const user = await ctx.context.internalAdapter.findUserById(outcome.session.userId);
    if (!user) {
      throw new AppError("unauthenticated", defineMessage("the account no longer exists"));
    }
    await setSessionCookie(ctx, { session: created, user });
    await endReplacedSession(deps.db, outcome.session.replaceSessionId, created.id);
  }
  if (outcome.clearsBinding) {
    ctx.setCookie(SSO_COOKIE, "", { ...FLOW_COOKIE, maxAge: 0 });
    return;
  }
  const binding = ctx.getCookie(SSO_COOKIE);
  if (binding) {
    ctx.setCookie(SSO_COOKIE, binding, { ...FLOW_COOKIE, maxAge: await flowSeconds(deps) });
  }
}

export function ssoAuthEndpoints(deps: Deps) {
  return {
    startSso: createAuthEndpoint(
      "/sso/start",
      {
        method: "POST",
        body: SsoStartSchema,
        metadata: { allowedMediaTypes: ["application/json"] },
      },
      async (ctx) => {
        const started = await startSsoFlow(deps, {
          ...ctx.body,
          session: await browserSessionOf(deps, ctx),
          ip: clientIp(ctx.headers ?? new Headers()),
        });
        ctx.setCookie(SSO_COOKIE, started.binding, {
          ...FLOW_COOKIE,
          sameSite: started.protocol === "saml" ? "none" : "lax",
          maxAge: await flowSeconds(deps),
        });
        return ctx.json({ url: started.location });
      },
    ),
    finishOidcSso: createAuthEndpoint("/sso/oidc/callback/:id", { method: "GET" }, async (ctx) => {
      const outcome = await finishOidcCallback(deps, {
        connectionId: ctx.params.id,
        search: new URL(ctx.request?.url ?? "http://invalid").search,
        binding: ctx.getCookie(SSO_COOKIE) ?? null,
        browserSession: await browserSessionOf(deps, ctx),
        ip: clientIp(ctx.headers ?? new Headers()),
      });
      await applyOutcome(deps, ctx, outcome);
      throw ctx.redirect(outcome.location);
    }),
    completeSamlSso: createAuthEndpoint("/sso/saml/complete/:id", { method: "GET" }, async (ctx) => {
      const outcome = await completeSamlResponse(deps, {
        requestId: ctx.params.id,
        binding: ctx.getCookie(SSO_COOKIE) ?? null,
        browserSession: await browserSessionOf(deps, ctx),
      });
      await applyOutcome(deps, ctx, outcome);
      throw ctx.redirect(outcome.location);
    }),
    completeSso: createAuthEndpoint("/sso/complete/:id", { method: "POST" }, async (ctx) => {
      const outcome = await completePendingLogin(deps, {
        requestId: ctx.params.id,
        binding: ctx.getCookie(SSO_COOKIE) ?? null,
        browserSession: await browserSessionOf(deps, ctx),
        ip: clientIp(ctx.headers ?? new Headers()),
      });
      await applyOutcome(deps, ctx, outcome);
      return ctx.json({ redirectTo: outcome.location });
    }),
    confirmSsoLink: createAuthEndpoint(
      "/sso/confirm-link",
      { method: "POST", body: z.object({ requestId: z.string().min(1).max(100) }).strict() },
      async (ctx) => {
        const session = await browserSessionOf(deps, ctx);
        if (!session) {
          throw new AppError("unauthenticated", defineMessage("sign in to continue"));
        }
        const outcome = await confirmSsoLink(deps, {
          requestId: ctx.body.requestId,
          binding: ctx.getCookie(SSO_COOKIE) ?? null,
          session,
          ip: clientIp(ctx.headers ?? new Headers()),
        });
        await applyOutcome(deps, ctx, outcome);
        return ctx.json({ redirectTo: outcome.location });
      },
    ),
  };
}
