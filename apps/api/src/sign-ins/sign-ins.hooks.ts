import { SOCIAL_PROVIDERS, type SocialProvider } from "@marquekey/db/social-providers";
import { defineMessage } from "@marquekey/i18n";
import { addSeconds } from "@marquekey/platform/time";
import type { BetterAuthPlugin, GenericEndpointContext } from "better-auth";
import { createAuthMiddleware, getSessionFromCtx, isAPIError } from "better-auth/api";
import { assertHumanSignIn } from "../cloud-signup/cloud-signup.service.ts";
import { clientIp, rateLimitAddress } from "../infra/client-ip.ts";
import type { Deps } from "../infra/context.ts";
import { AppError } from "../infra/errors.ts";
import { enforceRateLimit, perMinute } from "../infra/rate-limit.ts";
import type { readSettings } from "../infra/settings.ts";
import { assertSignInAllowed, assertWithinVendorPolicies } from "../members/members.service.ts";
import {
  assertKeepsPasskeyOrTotp,
  assertOwnPasskey,
  recordPasskeyAdded,
  recordPasskeyRemoved,
} from "../passkeys/passkeys.service.ts";
import { assertMayChangeFactors, resolveSessionById } from "../sessions/sessions.better-auth.ts";
import {
  assertReauthenticated,
  assertSignInAccountOpen,
  completeSignIn,
  countFailedPasswordCheck,
  countFailedSignIn,
  markSecondFactor,
  passkeyRelyingParty,
  throttlePasswordCheck,
  throttleSignInIp,
} from "../sessions/sessions.service.ts";
import {
  assertKeepsSecondFactor,
  checkSecondFactorVerification,
  ensureSecondFactorRemains,
  hashRecoveryCode,
  recordSecondFactorDisabled,
  recordSecondFactorVerification,
} from "../two-factors/two-factors.service.ts";
import { parseEmailAddress, recordPasswordChange, recordSocialAccount } from "../users/users.service.ts";

const TWO_FACTOR_COOKIE = "two_factor";
const SECOND_FACTOR_ROUTES = new Set(["/two-factor/verify-totp", "/two-factor/verify-backup-code"]);
const REAUTH_ROUTES = new Set([
  "/change-password",
  "/two-factor/enable",
  "/two-factor/disable",
  "/two-factor/generate-backup-codes",
  "/passkey/generate-register-options",
  "/passkey/verify-registration",
  "/passkey/delete-passkey",
  "/link-social",
  "/unlink-account",
]);
const FACTOR_ROUTES = new Set([...REAUTH_ROUTES, "/two-factor/verify-totp", "/passkey/update-passkey"]);
const PASSWORD_CHECK_ROUTES = new Set([
  "/change-password",
  "/two-factor/enable",
  "/two-factor/disable",
  "/two-factor/generate-backup-codes",
]);
const SOCIAL_ROUTES = new Set(["/sign-in/social", "/link-social", "/callback/:id"]);
const PASSKEY_SIGN_IN_ROUTES = new Set(["/passkey/generate-authenticate-options", "/passkey/verify-authentication"]);
export const AUTH_SETTING_KEYS = [
  "auth.passwordMinLength",
  "auth.passkeysEnabled",
  "auth.secondFactorPendingSeconds",
  "auth.passwordResetLinkMinutes",
  "auth.passwordResetPerAccountPerHour",
  "auth.sessionTtlHours",
] as const;

type Hook = NonNullable<NonNullable<BetterAuthPlugin["hooks"]>["before"]>[number];
type HookContext = Parameters<Parameters<typeof createAuthMiddleware>[0]>[0];

export type AuthSettings = Awaited<ReturnType<typeof readSettings<(typeof AUTH_SETTING_KEYS)[number]>>>;

export function firstFactorKey(pendingIdentifier: string): string {
  return `first-factor-${pendingIdentifier}`;
}

export async function pendingSecondFactorIdentifier(ctx: GenericEndpointContext): Promise<string> {
  const name = ctx.context.createAuthCookie(TWO_FACTOR_COOKIE).name;
  return (await ctx.getSignedCookie(name, ctx.context.secret)) || "";
}

async function pendingSecondFactor(ctx: GenericEndpointContext) {
  const identifier = await pendingSecondFactorIdentifier(ctx);
  const pending = identifier ? await ctx.context.internalAdapter.findVerificationValue(identifier) : null;
  if (!pending) {
    return null;
  }
  const firstFactor = await ctx.context.internalAdapter.findVerificationValue(firstFactorKey(identifier));
  return { userId: pending.value, hasFirstFactor: Boolean(firstFactor) };
}

function normalizedEmail(value: unknown): string {
  const email = typeof value === "string" ? parseEmailAddress(value) : null;
  if (!email) {
    throw new AppError(
      "invalid_request",
      defineMessage("email: enter a valid email address"),
      {},
      { setting: "email" },
    );
  }
  return email;
}

function routeNotFound() {
  return new AppError("not_found", defineMessage("route not found"));
}

export const isSocialProvider = (value: unknown): value is SocialProvider =>
  (SOCIAL_PROVIDERS as readonly unknown[]).includes(value);

export function beforeHooks(deps: Deps, settings: AuthSettings, enabledSocial: readonly SocialProvider[]): Hook[] {
  const hasPasskeys =
    settings["auth.passkeysEnabled"] && passkeyRelyingParty(deps.config.MARQUEKEY_PUBLIC_URL) !== null;
  const ipOf = (ctx: HookContext) => rateLimitAddress(clientIp(ctx.headers));
  return [
    {
      matcher: (ctx) => /^\/passkeys?\//.test(ctx.path ?? "") && !hasPasskeys,
      handler: createAuthMiddleware(async () => {
        throw routeNotFound();
      }),
    },
    {
      matcher: (ctx) => SOCIAL_ROUTES.has(ctx.path ?? ""),
      handler: createAuthMiddleware(async (ctx) => {
        const provider = ctx.path === "/callback/:id" ? ctx.params?.id : ctx.body?.provider;
        if (!isSocialProvider(provider) || !enabledSocial.includes(provider)) {
          throw routeNotFound();
        }
        const limit = await perMinute(deps.db, "auth.socialPerIpPerMinute");
        await enforceRateLimit(deps.db, `social:ip:${ipOf(ctx)}`, limit, deps.now());
        if (ctx.path === "/sign-in/social" || ctx.path === "/link-social") {
          const vendorName = ctx.path === "/sign-in/social" ? ctx.body?.additionalData?.vendorName : undefined;
          return {
            context: {
              body: {
                ...ctx.body,
                additionalData: typeof vendorName === "string" ? { vendorName: vendorName.slice(0, 100) } : undefined,
              },
            },
          };
        }
      }),
    },
    {
      matcher: (ctx) => ctx.path === "/sign-in/email",
      handler: createAuthMiddleware(async (ctx) => {
        const email = normalizedEmail(ctx.body?.email);
        await throttleSignInIp(deps, clientIp(ctx.headers));
        await assertHumanSignIn(deps, ctx.body?.turnstileToken, clientIp(ctx.headers));
        await assertSignInAccountOpen(deps, email);
        return { context: { body: { ...ctx.body, email, callbackURL: undefined, turnstileToken: undefined } } };
      }),
    },
    {
      matcher: (ctx) => ctx.path === "/request-password-reset",
      handler: createAuthMiddleware(async (ctx) => {
        const email = normalizedEmail(ctx.body?.email);
        const ipLimit = await perMinute(deps.db, "auth.passwordResetPerIpPerMinute");
        const accountLimit = { max: settings["auth.passwordResetPerAccountPerHour"], seconds: 3_600 };
        await enforceRateLimit(deps.db, `password-reset:ip:${ipOf(ctx)}`, ipLimit, deps.now());
        await assertHumanSignIn(deps, ctx.body?.turnstileToken, clientIp(ctx.headers));
        await enforceRateLimit(deps.db, `password-reset:account:${email}`, accountLimit, deps.now());
        return { context: { body: { email, redirectTo: "/reset-password" } } };
      }),
    },
    {
      matcher: (ctx) => ctx.path === "/reset-password",
      handler: createAuthMiddleware(async (ctx) => {
        const limit = await perMinute(deps.db, "auth.passwordResetPerIpPerMinute");
        await enforceRateLimit(deps.db, `reset-password:ip:${ipOf(ctx)}`, limit, deps.now());
      }),
    },
    {
      matcher: (ctx) => FACTOR_ROUTES.has(ctx.path ?? ""),
      handler: createAuthMiddleware(async (ctx) => {
        const found = await getSessionFromCtx(ctx);
        if (!found) {
          return;
        }
        const current = await assertMayChangeFactors(deps, found.session.id);
        if (!current) {
          throw new AppError("unauthenticated", defineMessage("sign in to continue"));
        }
        await assertWithinVendorPolicies(deps, current);
        if (REAUTH_ROUTES.has(ctx.path)) {
          await assertReauthenticated(deps, current, deps.db, "credentials");
        }
      }),
    },
    {
      matcher: (ctx) => PASSWORD_CHECK_ROUTES.has(ctx.path ?? ""),
      handler: createAuthMiddleware(async (ctx) => {
        const found = await getSessionFromCtx(ctx);
        if (found) {
          await throttlePasswordCheck(deps, found.session.userId, clientIp(ctx.headers));
        }
      }),
    },
    {
      matcher: (ctx) => ctx.path === "/change-password",
      handler: createAuthMiddleware(async (ctx) => ({
        context: { body: { ...ctx.body, revokeOtherSessions: false } },
      })),
    },
    {
      matcher: (ctx) => ctx.path === "/two-factor/disable",
      handler: createAuthMiddleware(async (ctx) => {
        const found = await getSessionFromCtx(ctx);
        if (found) {
          await assertKeepsSecondFactor(deps, found.session.userId);
        }
      }),
    },
    {
      matcher: (ctx) => ctx.path === "/passkey/delete-passkey" || ctx.path === "/passkey/update-passkey",
      handler: createAuthMiddleware(async (ctx) => {
        const found = await getSessionFromCtx(ctx);
        if (!found) {
          return;
        }
        const passkeyId = String(ctx.body?.id ?? "");
        await assertOwnPasskey(deps, found.session.userId, passkeyId);
        if (ctx.path === "/passkey/delete-passkey") {
          await assertKeepsPasskeyOrTotp(deps, found.session.userId, passkeyId);
        }
      }),
    },
    {
      matcher: (ctx) => ctx.path === "/passkey/verify-registration",
      handler: createAuthMiddleware(async (ctx) => {
        if (ctx.body?.createSession === true) {
          throw new AppError("invalid_request", defineMessage("createSession is not supported"));
        }
      }),
    },
    {
      matcher: (ctx) => PASSKEY_SIGN_IN_ROUTES.has(ctx.path ?? ""),
      handler: createAuthMiddleware(async (ctx) => {
        const limit = await perMinute(deps.db, "auth.passkeyPerIpPerMinute");
        await enforceRateLimit(deps.db, `passkey:ip:${ipOf(ctx)}`, limit, deps.now());
      }),
    },
    {
      matcher: (ctx) => SECOND_FACTOR_ROUTES.has(ctx.path ?? ""),
      handler: createAuthMiddleware(async (ctx) => {
        const found = await getSessionFromCtx(ctx);
        const isRecoveryCode = ctx.path === "/two-factor/verify-backup-code";
        await checkSecondFactorVerification(deps, {
          isRecoveryCode,
          body: ctx.body ?? {},
          session: found ? { id: found.session.id, userId: found.session.userId } : null,
          pending: found ? null : await pendingSecondFactor(ctx),
          ip: clientIp(ctx.headers),
        });
        if (isRecoveryCode && typeof ctx.body?.code === "string") {
          return { context: { body: { ...ctx.body, code: hashRecoveryCode(ctx.body.code) } } };
        }
      }),
    },
  ];
}

async function refuseWhenSsoRequired(
  deps: Deps,
  ctx: HookContext,
  attempt: { email: string; pendingIdentifier: string | null },
) {
  try {
    await assertSignInAllowed(deps, attempt.email);
  } catch (error) {
    const created = ctx.context.newSession?.session;
    if (created) {
      await ctx.context.internalAdapter.deleteSession(created.token);
    }
    if (attempt.pendingIdentifier) {
      await ctx.context.internalAdapter.deleteVerificationByIdentifier(attempt.pendingIdentifier);
    }
    throw error;
  }
}

export function afterHooks(deps: Deps, settings: AuthSettings): Hook[] {
  const sessionOf = (ctx: HookContext) => ctx.context.newSession?.session ?? ctx.context.session?.session ?? null;
  const succeeded = (ctx: HookContext) => !isAPIError(ctx.context.returned);
  return [
    {
      matcher: (ctx) => ctx.path === "/sign-in/email",
      handler: createAuthMiddleware(async (ctx) => {
        const returned = ctx.context.returned;
        const cookieName = ctx.context.createAuthCookie(TWO_FACTOR_COOKIE).name;
        const pendingCookie = ctx.context.responseHeaders
          ?.getSetCookie()
          .find((cookie) => cookie.startsWith(`${cookieName}=`));
        const signed = decodeURIComponent(pendingCookie?.slice(cookieName.length + 1).split(";")[0] ?? "");
        const pendingIdentifier = signed.slice(0, signed.lastIndexOf("."));
        if (!isAPIError(returned)) {
          await refuseWhenSsoRequired(deps, ctx, {
            email: normalizedEmail(ctx.body?.email),
            pendingIdentifier: pendingCookie ? pendingIdentifier : null,
          });
        }
        if (!isAPIError(returned) && pendingCookie) {
          await ctx.context.internalAdapter.createVerificationValue({
            identifier: firstFactorKey(pendingIdentifier),
            value: "password",
            expiresAt: addSeconds(deps.now(), settings["auth.secondFactorPendingSeconds"]),
          });
          return ctx.json({ twoFactorRedirect: true });
        }
        if (!isAPIError(returned)) {
          return ctx.json({ status: true });
        }
        if (returned.statusCode === 401) {
          await countFailedSignIn(deps, normalizedEmail(ctx.body?.email));
        }
      }),
    },
    {
      matcher: (ctx) => PASSWORD_CHECK_ROUTES.has(ctx.path ?? ""),
      handler: createAuthMiddleware(async (ctx) => {
        const session = ctx.context.session?.session;
        const returned = ctx.context.returned;
        if (session && isAPIError(returned) && returned.body?.code === "INVALID_PASSWORD") {
          await countFailedPasswordCheck(deps, session.userId);
        }
      }),
    },
    {
      matcher: (ctx) => ctx.path === "/change-password",
      handler: createAuthMiddleware(async (ctx) => {
        const session = sessionOf(ctx);
        if (!succeeded(ctx) || !session) {
          return;
        }
        await recordPasswordChange(deps, session.userId, session.id);
        return ctx.json({ status: true });
      }),
    },
    {
      matcher: (ctx) => ctx.path === "/passkey/verify-authentication",
      handler: createAuthMiddleware(async (ctx) => {
        const user = ctx.context.newSession?.user;
        if (succeeded(ctx) && user) {
          await refuseWhenSsoRequired(deps, ctx, { email: user.email, pendingIdentifier: null });
        }
        if (succeeded(ctx)) {
          return ctx.json({ status: true });
        }
      }),
    },
    {
      matcher: (ctx) => ctx.path === "/passkey/verify-registration",
      handler: createAuthMiddleware(async (ctx) => {
        const session = sessionOf(ctx);
        if (!succeeded(ctx) || !session) {
          return;
        }
        const current = await resolveSessionById(deps, session.id);
        if (current && !current.secondFactorAt) {
          await markSecondFactor(deps.db, session.id, deps.now());
        }
        await recordPasskeyAdded(deps, session.userId);
      }),
    },
    {
      matcher: (ctx) => ctx.path === "/passkey/delete-passkey" || ctx.path === "/two-factor/disable",
      handler: createAuthMiddleware(async (ctx) => {
        const session = sessionOf(ctx);
        if (!succeeded(ctx) || !session) {
          return;
        }
        if (ctx.path === "/two-factor/disable") {
          await recordSecondFactorDisabled(deps, session.userId);
        } else {
          await recordPasskeyRemoved(deps, session.userId);
        }
        await ensureSecondFactorRemains(deps, session.userId);
      }),
    },
    {
      matcher: (ctx) => ctx.path === "/unlink-account",
      handler: createAuthMiddleware(async (ctx) => {
        const session = sessionOf(ctx);
        if (succeeded(ctx) && session) {
          await recordSocialAccount(deps, session.userId, "user.social_account_unlinked", {
            accountId: String(ctx.body?.accountId ?? ""),
          });
        }
      }),
    },
    {
      matcher: (ctx) => SECOND_FACTOR_ROUTES.has(ctx.path ?? ""),
      handler: createAuthMiddleware(async (ctx) => {
        const returned = ctx.context.returned;
        const userId =
          ctx.context.newSession?.user.id ??
          ctx.context.session?.user.id ??
          (await pendingSecondFactor(ctx))?.userId ??
          null;
        await recordSecondFactorVerification(deps, {
          userId,
          errorCode: isAPIError(returned) ? String(returned.body?.code ?? "") : null,
          isEnabling: Boolean(ctx.context.session),
        });
        if (!isAPIError(returned)) {
          return ctx.json({ status: true });
        }
      }),
    },
    {
      matcher: () => true,
      handler: createAuthMiddleware(async (ctx) => {
        const created = ctx.context.newSession?.session;
        const returned = ctx.context.returned;
        const isRedirect = isAPIError(returned) && returned.statusCode >= 300 && returned.statusCode < 400;
        if (created && !ctx.context.session && (succeeded(ctx) || isRedirect)) {
          await completeSignIn(deps, created.id);
        }
      }),
    },
  ];
}
