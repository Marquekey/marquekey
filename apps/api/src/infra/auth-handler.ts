import { type ApiMessage, defineMessage } from "@marquekey/i18n";
import type { Context } from "hono";
import {
  canonicalCookieHeader,
  EXPIRED_SESSION_COOKIE,
  hasRepeatedSessionCookie,
  isCliToken,
} from "../sessions/sessions.better-auth.ts";
import { bearerTokenOf, hasBearerToken } from "./client-ip.ts";
import type { App, AppEnv } from "./context.ts";
import { AppError, type ErrorCode, notFound } from "./errors.ts";
import { problem } from "./http.ts";
import { type IdentityExtension, identityExtensions } from "./identity.ts";

export const AUTH_ROUTES = [
  "POST /sign-in/email",
  "POST /sign-out",
  "POST /request-password-reset",
  "POST /reset-password",
  "POST /change-password",
  "POST /two-factor/enable",
  "POST /two-factor/disable",
  "POST /two-factor/generate-backup-codes",
  "POST /two-factor/verify-totp",
  "POST /two-factor/verify-backup-code",
  "GET /passkey/generate-register-options",
  "POST /passkey/verify-registration",
  "GET /passkey/generate-authenticate-options",
  "POST /passkey/verify-authentication",
  "GET /passkey/list-user-passkeys",
  "POST /passkey/update-passkey",
  "POST /passkey/delete-passkey",
  "POST /sign-in/social",
  "GET /callback/:id",
  "POST /link-social",
  "POST /unlink-account",
  "POST /sso/start",
  "GET /sso/oidc/callback/:id",
  "GET /sso/saml/complete/:id",
  "POST /sso/complete/:id",
  "POST /sso/confirm-link",
] as const;

const ROUTE_TEMPLATES: [RegExp, string][] = [
  [/^GET \/callback\/[a-z]+$/, "GET /callback/:id"],
  [/^GET \/sso\/oidc\/callback\/[A-Za-z0-9_]+$/, "GET /sso/oidc/callback/:id"],
  [/^GET \/sso\/saml\/complete\/[A-Za-z0-9_]+$/, "GET /sso/saml/complete/:id"],
  [/^POST \/sso\/complete\/[A-Za-z0-9_]+$/, "POST /sso/complete/:id"],
];

const ORIGIN_REJECTED: { code: ErrorCode; message: ApiMessage } = {
  code: "invalid_origin",
  message: defineMessage("the request did not come from a page of this site"),
};

const AUTH_ERRORS: Record<string, { code: ErrorCode; message: ApiMessage; setting?: string }> = {
  unauthorized: { code: "unauthenticated", message: defineMessage("sign in to continue") },
  invalid_email_or_password: { code: "unauthenticated", message: defineMessage("Invalid email or password") },
  invalid_password: {
    code: "invalid_password",
    message: defineMessage("the password is not correct"),
    setting: "password",
  },
  invalid_email: {
    code: "invalid_request",
    message: defineMessage("email: enter a valid email address"),
    setting: "email",
  },
  invalid_token: { code: "invalid_request", message: defineMessage("the link is not valid or expired") },
  token_expired: { code: "invalid_request", message: defineMessage("the link is not valid or expired") },
  password_too_short: {
    code: "invalid_request",
    message: defineMessage("password: the password is too short"),
    setting: "newPassword",
  },
  password_too_long: {
    code: "invalid_request",
    message: defineMessage("password: the password is too long"),
    setting: "newPassword",
  },
  email_not_verified: {
    code: "email_not_verified",
    message: defineMessage("verify your email with the link we sent you before signing in"),
  },
  invalid_code: { code: "invalid_second_factor", message: defineMessage("the code is not valid") },
  invalid_backup_code: { code: "invalid_second_factor", message: defineMessage("the recovery code is not valid") },
  invalid_two_factor_cookie: { code: "unauthenticated", message: defineMessage("this sign-in expired; sign in again") },
  too_many_attempts_request_new_code: {
    code: "rate_limited",
    message: defineMessage("too many attempts; sign in again"),
  },
  totp_not_enabled: { code: "invalid_request", message: defineMessage("two-factor authentication is not on") },
  totp_already_enabled: { code: "invalid_request", message: defineMessage("two-factor authentication is already on") },
  passkey_not_found: { code: "invalid_passkey", message: defineMessage("the passkey was not found") },
  challenge_not_found: { code: "invalid_passkey", message: defineMessage("the passkey challenge expired; try again") },
  authentication_failed: { code: "invalid_passkey", message: defineMessage("the passkey was not accepted") },
  failed_to_verify_registration: {
    code: "invalid_passkey",
    message: defineMessage("the passkey could not be registered"),
  },
  previously_registered: { code: "invalid_passkey", message: defineMessage("this passkey is already registered") },
  failed_to_unlink_last_account: {
    code: "invalid_request",
    message: defineMessage("you cannot remove your last sign-in method"),
  },
  social_account_already_linked: {
    code: "invalid_request",
    message: defineMessage("this account is already linked to another user"),
  },
  invalid_origin: ORIGIN_REJECTED,
  missing_or_null_origin: ORIGIN_REJECTED,
  cross_site_navigation_login_blocked: ORIGIN_REJECTED,
  account_not_found: { code: "not_found", message: defineMessage("the sign-in method was not found") },
  user_not_found: { code: "unauthenticated", message: defineMessage("Invalid email or password") },
};

async function authProblem(c: Context<AppEnv>, response: Response) {
  const body = (await response.json().catch(() => ({}))) as { code?: string };
  const known = AUTH_ERRORS[(body.code ?? "").toLowerCase()];
  const setting =
    known?.code === "invalid_password" && c.req.path.endsWith("/change-password") ? "currentPassword" : known?.setting;
  const error = known
    ? new AppError(known.code, known.message, {}, setting ? { setting } : undefined)
    : new AppError(response.status === 401 ? "unauthenticated" : "invalid_request", defineMessage("request failed"));
  const answer = problem(c, error);
  for (const cookie of response.headers.getSetCookie()) {
    answer.headers.append("set-cookie", cookie);
  }
  return answer;
}

function redirectingErrorPage(c: Context<AppEnv>, extension: IdentityExtension, error: unknown): Response {
  if (!(error instanceof AppError)) {
    throw error;
  }
  c.var.deps.log("auth.login.failed", { method: extension.id, reason: error.code, detail: error.message });
  const location = `${extension.errorPath}?error=${encodeURIComponent(error.code)}`;
  return new Response(null, { status: 302, headers: { location } });
}

function forwardedHeaders(raw: Headers): Headers {
  const headers = new Headers(raw);
  if (isCliToken(bearerTokenOf(headers))) {
    throw new AppError(
      "panel_session_required",
      defineMessage("this action needs a signed-in dashboard session; open it in your browser"),
    );
  }
  if (hasBearerToken(headers)) {
    headers.delete("cookie");
  }
  const cookie = headers.get("cookie");
  if (cookie !== null) {
    headers.set("cookie", canonicalCookieHeader(cookie));
  }
  return headers;
}

export function registerAuthHandler(app: App) {
  app.on(["GET", "POST"], "/v1/auth/*", async (c) => {
    const requested = `${c.req.method} ${c.req.path.slice("/v1/auth".length)}`;
    const route = ROUTE_TEMPLATES.find(([pattern]) => pattern.test(requested))?.[1] ?? requested;
    if (!(AUTH_ROUTES as readonly string[]).includes(route)) {
      throw notFound("route");
    }
    const isRepeated = hasRepeatedSessionCookie(c.req.header("cookie") ?? "");
    if (isRepeated) {
      c.header("set-cookie", EXPIRED_SESSION_COOKIE, { append: true });
    }
    const headers = forwardedHeaders(c.req.raw.headers);
    const auth = await c.var.deps.auth.get();
    const redirecting = (await identityExtensions()).find((extension) => extension.redirectRoutes.includes(route));
    const response = redirecting
      ? await auth
          .handler(new Request(c.req.raw, { headers }))
          .catch((error: unknown) => redirectingErrorPage(c, redirecting, error))
      : await auth.handler(new Request(c.req.raw, { headers }));
    const answer =
      response.status < 400 || !response.headers.get("content-type")?.includes("application/json")
        ? response
        : await authProblem(c, response);
    if (!isRepeated || answer.headers.getSetCookie().includes(EXPIRED_SESSION_COOKIE)) {
      return answer;
    }
    const expired = new Response(answer.body, answer);
    expired.headers.append("set-cookie", EXPIRED_SESSION_COOKIE);
    return expired;
  });
}
