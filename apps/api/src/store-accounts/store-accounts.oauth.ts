import { createHash, createHmac } from "node:crypto";
import { liveOrTestSchema } from "@marquekey/contracts/primitives";
import { STORE_SOCIAL_PROVIDERS, type StoreSocialProvider } from "@marquekey/db/store-users";
import { defineMessage, type Locale } from "@marquekey/i18n";
import { z } from "zod";
import type { Deps } from "../infra/context.ts";
import { b64urlDecode, b64urlEncode, timingSafeEqual } from "../infra/encoding.ts";
import { AppError } from "../infra/errors.ts";
import { OutboundError } from "../infra/outbound-http.ts";
import { instanceSetting } from "../infra/settings.ts";
import {
  enabledProviderCredentials,
  STORE_CALLBACK_PATH,
} from "../store-social-providers/store-social-providers.service.ts";
import { accountView, type SocialIdentity, signInCustomer, type VerifiedIdentity } from "./store-accounts.service.ts";
import {
  createStoreSession,
  invalidToken,
  limitSignIn,
  type RequestMeta,
  type StoreHost,
} from "./store-accounts.session.ts";

const STATE_LABEL = "marquekey:store-oauth-state:";
const RANDOM_BYTES = 32;

export const STATE_COOKIE = "mk_store_oauth";

const ENDPOINTS: Record<StoreSocialProvider, { authorize: string; token: string; scope: string }> = {
  google: {
    authorize: "https://accounts.google.com/o/oauth2/v2/auth",
    token: "https://oauth2.googleapis.com/token",
    scope: "openid email profile",
  },
  github: {
    authorize: "https://github.com/login/oauth/authorize",
    token: "https://github.com/login/oauth/access_token",
    scope: "read:user user:email",
  },
};

const GOOGLE_USERINFO = "https://openidconnect.googleapis.com/v1/userinfo";
const GITHUB_USER = "https://api.github.com/user";
const GITHUB_EMAILS = "https://api.github.com/user/emails";

const OAuthState = z.object({
  vendorId: z.string(),
  mode: liveOrTestSchema,
  provider: z.enum(STORE_SOCIAL_PROVIDERS),
  state: z.string(),
  verifier: z.string(),
  expiresAt: z.number().int(),
});

type OAuthStateValue = z.infer<typeof OAuthState>;

const TokenResponse = z.object({ access_token: z.string().min(1) });
const GoogleProfile = z.object({
  sub: z.string().min(1),
  email: z.string().email(),
  email_verified: z.literal(true),
  name: z.string().optional(),
});
const GithubUser = z.object({ id: z.number().int(), name: z.string().nullable().optional() });
const GithubEmails = z.array(z.object({ email: z.string().email(), primary: z.boolean(), verified: z.boolean() }));

function redirectUri(host: StoreHost, provider: StoreSocialProvider): string {
  return `${host.origin}${host.prefix}${STORE_CALLBACK_PATH}/${provider}`;
}

function stateSignature(deps: Pick<Deps, "config">, payload: string): string {
  return createHmac("sha256", deps.config.MARQUEKEY_STORE_SECRET).update(`${STATE_LABEL}${payload}`).digest("hex");
}

function signState(deps: Pick<Deps, "config">, state: OAuthStateValue): string {
  const payload = b64urlEncode(new TextEncoder().encode(JSON.stringify(state)));
  return `${payload}.${stateSignature(deps, payload)}`;
}

function readState(deps: Pick<Deps, "config" | "now">, value: string | undefined): OAuthStateValue | null {
  const [payload = "", signature = "", ...rest] = (value ?? "").split(".");
  if (rest.length > 0 || !timingSafeEqual(signature, stateSignature(deps, payload))) {
    return null;
  }
  try {
    const parsed = OAuthState.safeParse(JSON.parse(new TextDecoder().decode(b64urlDecode(payload))));
    return parsed.success && parsed.data.expiresAt * 1000 > deps.now().getTime() ? parsed.data : null;
  } catch {
    return null;
  }
}

function challengeOf(verifier: string): string {
  return createHash("sha256").update(verifier).digest("base64url");
}

export async function startSocialSignIn(deps: Deps, host: StoreHost, provider: StoreSocialProvider, ip: string) {
  await limitSignIn(deps, ip);
  const credentials = await enabledProviderCredentials(deps, host.vendorId, provider);
  if (!credentials) {
    throw new AppError("not_found", defineMessage("this sign-in method is not available"));
  }
  const minutes = await instanceSetting(deps.db, "store.oauthStateTtlMinutes");
  const state = deps.randomBytes(RANDOM_BYTES).toString("base64url");
  const verifier = deps.randomBytes(RANDOM_BYTES).toString("base64url");
  const cookie = signState(deps, {
    vendorId: host.vendorId,
    mode: host.mode,
    provider,
    state,
    verifier,
    expiresAt: Math.floor(deps.now().getTime() / 1000) + minutes * 60,
  });
  const endpoint = ENDPOINTS[provider];
  const url = new URL(endpoint.authorize);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", credentials.clientId);
  url.searchParams.set("redirect_uri", redirectUri(host, provider));
  url.searchParams.set("scope", endpoint.scope);
  url.searchParams.set("state", state);
  url.searchParams.set("code_challenge", challengeOf(verifier));
  url.searchParams.set("code_challenge_method", "S256");
  return { url: url.toString(), cookie, maxAge: minutes * 60 };
}

type OutboundInit = Parameters<Deps["outbound"]["fetch"]>[1];

async function fetchJson<T extends z.ZodType>(
  deps: Deps,
  url: string,
  init: OutboundInit,
  schema: T,
): Promise<z.infer<T>> {
  const response = await deps.outbound.fetch(url, init).catch((error: unknown) => {
    throw error instanceof OutboundError ? invalidToken() : error;
  });
  if (!response.ok) {
    throw invalidToken();
  }
  const parsed = schema.safeParse(await response.json().catch(() => null));
  if (!parsed.success) {
    throw invalidToken();
  }
  return parsed.data;
}

async function accessToken(
  deps: Deps,
  host: StoreHost,
  provider: StoreSocialProvider,
  credentials: { clientId: string; clientSecret: string },
  code: string,
  verifier: string,
): Promise<string> {
  const grant = await fetchJson(
    deps,
    ENDPOINTS[provider].token,
    {
      method: "POST",
      headers: { accept: "application/json", "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        client_id: credentials.clientId,
        client_secret: credentials.clientSecret,
        code,
        redirect_uri: redirectUri(host, provider),
        code_verifier: verifier,
      }),
    },
    TokenResponse,
  );
  return grant.access_token;
}

async function identityOf(
  deps: Deps,
  provider: StoreSocialProvider,
  token: string,
): Promise<{ email: string; name: string | null; social: SocialIdentity }> {
  const headers = { accept: "application/json", authorization: `Bearer ${token}` };
  if (provider === "google") {
    const profile = await fetchJson(deps, GOOGLE_USERINFO, { headers }, GoogleProfile);
    return { email: profile.email, name: profile.name ?? null, social: { provider, sub: profile.sub } };
  }
  const user = await fetchJson(deps, GITHUB_USER, { headers }, GithubUser);
  const emails = await fetchJson(deps, GITHUB_EMAILS, { headers }, GithubEmails);
  const primary = emails.find((entry) => entry.primary && entry.verified);
  if (!primary) {
    throw invalidToken();
  }
  return { email: primary.email, name: user.name ?? null, social: { provider, id: String(user.id) } };
}

export async function completeSocialSignIn(
  deps: Deps,
  host: StoreHost,
  provider: StoreSocialProvider,
  input: { code?: string | undefined; state?: string | undefined; cookie: string | undefined; locale: Locale },
  meta: RequestMeta,
) {
  await limitSignIn(deps, meta.ip);
  const saved = readState(deps, input.cookie);
  const { code } = input;
  if (
    saved === null ||
    code === undefined ||
    saved.vendorId !== host.vendorId ||
    saved.mode !== host.mode ||
    saved.provider !== provider ||
    !timingSafeEqual(saved.state, input.state ?? "")
  ) {
    throw invalidToken();
  }
  const credentials = await enabledProviderCredentials(deps, host.vendorId, provider);
  if (!credentials) {
    throw invalidToken();
  }
  const token = await accessToken(deps, host, provider, credentials, code, saved.verifier);
  const identity: VerifiedIdentity = { ...(await identityOf(deps, provider, token)), locale: input.locale };
  return deps.db.transaction(async (tx) => {
    const customer = await signInCustomer(deps, tx, host, identity);
    const session = await createStoreSession(deps, tx, host, customer.id, meta);
    return { session, account: await accountView(tx, host, customer) };
  });
}
