import { passkey } from "@better-auth/passkey";
import { passkeys } from "@marquekey/db/passkeys";
import { sessions } from "@marquekey/db/sessions";
import { instanceSettings } from "@marquekey/db/settings";
import { SOCIAL_PROVIDERS, type SocialProvider, socialProviders } from "@marquekey/db/social-providers";
import { twoFactors } from "@marquekey/db/two-factors";
import { accounts, users, verifications } from "@marquekey/db/users";
import { defineMessage } from "@marquekey/i18n";
import { type IdPrefix, newId } from "@marquekey/platform/ids";
import { APIError, type BetterAuthPlugin, betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { getOAuthState } from "better-auth/api";
import { twoFactor } from "better-auth/plugins/two-factor";
import { github, google } from "better-auth/social-providers";
import { inArray, sql } from "drizzle-orm";
import { COOKIE_PREFIX, newSessionFields } from "../sessions/sessions.better-auth.ts";
import {
  AUTH_SETTING_KEYS,
  type AuthSettings,
  afterHooks,
  beforeHooks,
  firstFactorKey,
  isSocialProvider,
  pendingSecondFactorIdentifier,
} from "../sign-ins/sign-ins.hooks.ts";
import {
  acceptSocialProfile,
  readSocialCredentials,
  type SocialCredentials,
  type SocialProfile,
} from "../social-providers/social-providers.service.ts";
import { recoveryCodeStorage } from "../two-factors/two-factors.service.ts";
import {
  queuePasswordReset,
  recordPasswordReset,
  recordSocialAccount,
  singleVendorOf,
} from "../users/users.service.ts";
import { CLIENT_IP_HEADER } from "./client-ip.ts";
import type { Deps } from "./context.ts";
import { AppError } from "./errors.ts";
import { type IdentityExtension, identityExtensions } from "./identity.ts";
import { readSettings } from "./settings.ts";

const PRODUCT_NAME = "Marquekey";
const ID_PREFIX_BY_MODEL: Record<string, IdPrefix> = {
  user: "usr_",
  session: "ses_",
  account: "lgn_",
  verification: "vrf_",
  twoFactor: "tfa_",
  passkey: "psk_",
};

interface Auth {
  handler: (request: Request) => Promise<Response>;
}

function buildAuth(
  deps: Deps,
  settings: AuthSettings,
  credentials: Partial<Record<SocialProvider, SocialCredentials>>,
  extensions: readonly IdentityExtension[],
): Auth {
  const publicUrl = deps.config.MARQUEKEY_PUBLIC_URL;
  const enabledSocial = SOCIAL_PROVIDERS.filter((provider) => credentials[provider]);
  const socialOptions = (provider: SocialProvider) => ({
    clientId: credentials[provider]?.clientId ?? "unconfigured",
    clientSecret: credentials[provider]?.clientSecret ?? "unconfigured",
    disableIdTokenSignIn: true,
    disableSignUp: true,
  });
  const baseProviders = { github: github(socialOptions("github")), google: google(socialOptions("google")) };
  const verifiedUserInfo = async <T extends { user: SocialProfile }>(provider: SocialProvider, info: T) => {
    const state = await getOAuthState();
    const result = await acceptSocialProfile(deps, provider, info.user, {
      isLink: Boolean(state?.link),
      vendorName: state?.vendorName,
    });
    if (result.status === "rejected") {
      const location = new URL(state?.errorURL ?? "/dashboard/login", publicUrl);
      location.searchParams.set("error", result.reason);
      throw new APIError("FOUND", undefined, { Location: `${location.pathname}${location.search}` });
    }
    return { ...info, user: { ...info.user, email: result.email, name: result.name } };
  };
  const withoutOAuthTokens = async () => ({ data: { accessToken: null, refreshToken: null, idToken: null } });
  const plugin = {
    id: "marquekey-auth",
    hooks: { before: beforeHooks(deps, settings, enabledSocial), after: afterHooks(deps, settings) },
    endpoints: Object.assign({}, ...extensions.map((extension) => extension.endpoints(deps))),
  } satisfies BetterAuthPlugin;
  return betterAuth({
    appName: PRODUCT_NAME,
    baseURL: publicUrl,
    basePath: "/v1/auth",
    secret: deps.config.MARQUEKEY_SESSION_SECRET,
    trustedOrigins: [publicUrl],
    telemetry: { enabled: false },
    logger: { disabled: true },
    rateLimit: { enabled: false },
    onAPIError: { throw: true, errorURL: `${publicUrl}/dashboard/login` },
    database: drizzleAdapter(deps.db, {
      provider: "pg",
      schema: {
        user: users,
        session: sessions,
        account: accounts,
        verification: verifications,
        twoFactor: twoFactors,
        passkey: passkeys,
      },
    }),
    user: {
      additionalFields: {
        locale: { type: "string", required: false, input: false },
        isInstanceOperator: { type: "boolean", required: false, input: false },
        deactivatedAt: { type: "date", required: false, input: false },
      },
    },
    session: {
      expiresIn: settings["auth.sessionTtlHours"] * 3_600,
      disableSessionRefresh: true,
      cookieCache: { enabled: false },
      freshAge: 0,
      additionalFields: {
        authMethod: { type: "string", required: true, input: false },
        secondFactorAt: { type: "date", required: false, input: false },
        authenticatedAt: { type: "date", required: true, input: false },
        reauthenticatedAt: { type: "date", required: false, input: false },
        reauthMethod: { type: "string", required: false, input: false },
        lastActiveAt: { type: "date", required: true, input: false },
        vendorId: { type: "string", required: false, input: false },
        ssoConnectionId: { type: "string", required: false, input: false },
        idpMfa: { type: "boolean", required: false, input: false },
      },
    },
    verification: { storeIdentifier: "hashed" },
    account: { accountLinking: { enabled: true, allowDifferentEmails: false } },
    socialProviders: {
      github: {
        ...socialOptions("github"),
        getUserInfo: async (token) => {
          const info = await baseProviders.github.getUserInfo(token);
          return info && verifiedUserInfo("github", info);
        },
      },
      google: {
        ...socialOptions("google"),
        getUserInfo: async (token) => {
          const info = await baseProviders.google.getUserInfo(token);
          return info && verifiedUserInfo("google", info);
        },
      },
    },
    emailAndPassword: {
      enabled: true,
      disableSignUp: true,
      requireEmailVerification: true,
      autoSignIn: false,
      minPasswordLength: settings["auth.passwordMinLength"],
      maxPasswordLength: 128,
      resetPasswordTokenExpiresIn: settings["auth.passwordResetLinkMinutes"] * 60,
      revokeSessionsOnPasswordReset: true,
      sendResetPassword: async ({ user, token }) => {
        for (const extension of extensions) {
          if (await extension.ownsEmail(deps.db, user.email)) {
            return;
          }
        }
        queuePasswordReset(deps, {
          userId: user.id,
          email: user.email,
          token,
          minutes: settings["auth.passwordResetLinkMinutes"],
        });
      },
      onPasswordReset: async ({ user }) => {
        await recordPasswordReset(deps, user.id);
      },
    },
    databaseHooks: {
      user: { create: { before: async () => ({ data: { createdAt: deps.now(), updatedAt: deps.now() } }) } },
      account: {
        create: {
          before: withoutOAuthTokens,
          after: async (account) => {
            if (isSocialProvider(account.providerId)) {
              await recordSocialAccount(deps, account.userId, "user.social_account_linked", {
                provider: account.providerId,
                accountId: account.id,
              });
            }
          },
        },
        update: { before: withoutOAuthTokens },
      },
      session: {
        create: {
          before: async (session, context) => {
            const path = context?.path ?? "";
            const data = await newSessionFields(deps, {
              userId: session.userId,
              path,
              signInKey: [path, context?.params?.id].filter(Boolean).join("/"),
              isReissue: "authMethod" in session && Boolean(session.authMethod),
              pendingFirstFactor: async () =>
                context
                  ? (
                      await context.context.internalAdapter.consumeVerificationValue(
                        firstFactorKey(await pendingSecondFactorIdentifier(context)),
                      )
                    )?.value
                  : null,
              vendorId: await singleVendorOf(deps.db, session.userId),
            });
            return { data };
          },
        },
      },
    },
    advanced: {
      disableOriginCheck: false,
      disableCSRFCheck: false,
      cookiePrefix: COOKIE_PREFIX,
      useSecureCookies: false,
      defaultCookieAttributes: { secure: true },
      ipAddress: { ipAddressHeaders: [CLIENT_IP_HEADER] },
      database: {
        generateId: ({ model }) => {
          const prefix = ID_PREFIX_BY_MODEL[model];
          if (!prefix) {
            throw new AppError("internal_error", defineMessage("better-auth asked for an id of an unknown model"));
          }
          return newId(prefix, deps.now());
        },
      },
    },
    plugins: [
      twoFactor({
        issuer: PRODUCT_NAME,
        allowPasswordless: true,
        twoFactorCookieMaxAge: settings["auth.secondFactorPendingSeconds"],
        backupCodeOptions: { storeBackupCodes: recoveryCodeStorage(deps.config.MARQUEKEY_SESSION_SECRET) },
        accountLockout: { enabled: false },
      }),
      passkey({
        rpID: new URL(publicUrl).hostname,
        rpName: PRODUCT_NAME,
        origin: new URL(publicUrl).origin,
        authenticatorSelection: { residentKey: "required", userVerification: "required" },
        authentication: {
          afterVerification: async ({ verification }) => {
            if (!verification.authenticationInfo.userVerified) {
              throw new AppError("invalid_passkey", defineMessage("your authenticator did not verify you"));
            }
          },
        },
      }),
      plugin,
    ],
  });
}

export interface AuthRuntime {
  get(): Promise<Auth>;
}

async function authConfigVersion(deps: Deps): Promise<string> {
  const [settings] = await deps.db
    .select({
      digest: sql<string>`md5(coalesce(string_agg(${instanceSettings.key} || '=' || ${instanceSettings.value}::text, ',' order by ${instanceSettings.key}), ''))`,
    })
    .from(instanceSettings)
    .where(inArray(instanceSettings.key, [...AUTH_SETTING_KEYS]));
  const [social] = await deps.db
    .select({
      digest: sql<string>`md5(coalesce(string_agg(${socialProviders.provider} || '=' || ${socialProviders.clientId} || '=' || ${socialProviders.clientSecretEnc}, ',' order by ${socialProviders.provider}), ''))`,
    })
    .from(socialProviders);
  return `${settings?.digest}:${social?.digest}`;
}

export function createAuthRuntime(base: Omit<Deps, "auth">): AuthRuntime {
  let built: { version: string; auth: Promise<Auth> } | null = null;
  const deps: Deps = { ...base, auth: { get: () => runtime.get() } };
  const runtime: AuthRuntime = {
    async get() {
      const version = await authConfigVersion(deps);
      if (built?.version !== version) {
        const load = async () =>
          buildAuth(
            deps,
            await readSettings(deps.db, AUTH_SETTING_KEYS),
            await readSocialCredentials(deps),
            await identityExtensions(),
          );
        const entry = { version, auth: load() };
        built = entry;
        entry.auth.catch(() => {
          if (built === entry) {
            built = null;
          }
        });
      }
      return built.auth;
    },
  };
  return runtime;
}
