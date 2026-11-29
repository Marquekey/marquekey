import type { SocialProvider } from "@marquekey/db/social-providers";

export interface LabIdentity {
  id?: string;
  email: string;
  name: string;
  isEmailVerified: boolean;
}

interface IssuedCode {
  provider: SocialProvider;
  identity: Required<LabIdentity>;
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
}

const PROVIDER_HOSTS = new Set([
  "github.com",
  "api.github.com",
  "accounts.google.com",
  "oauth2.googleapis.com",
  "www.googleapis.com",
]);
const AUTHORIZE_PATHS: Record<string, SocialProvider> = {
  "/login/oauth/authorize": "github",
  "/o/oauth2/v2/auth": "google",
};
const KEY_ID = "lab-key";
const encoder = new TextEncoder();

function base64url(bytes: ArrayBuffer | Uint8Array): string {
  return Buffer.from(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)).toString("base64url");
}

function randomToken(): string {
  return base64url(crypto.getRandomValues(new Uint8Array(24)));
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

export async function createSocialLab() {
  const keys = await crypto.subtle.generateKey(
    { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    true,
    ["sign", "verify"],
  );
  const codes = new Map<string, IssuedCode>();
  const accessTokens = new Map<string, Required<LabIdentity>>();

  async function authorize(authorizationUrl: string, identity: LabIdentity): Promise<string> {
    const url = new URL(authorizationUrl);
    const provider = AUTHORIZE_PATHS[url.pathname];
    const redirectUri = url.searchParams.get("redirect_uri");
    if (!provider || !redirectUri) {
      throw new Error(`not an authorization URL of the lab: ${authorizationUrl}`);
    }
    const code = randomToken();
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(identity.email.toLowerCase())));
    const derivedId = String(Number.parseInt(Buffer.from(digest.slice(0, 5)).toString("hex"), 16));
    codes.set(code, {
      provider,
      identity: { ...identity, id: identity.id || derivedId },
      clientId: url.searchParams.get("client_id") ?? "",
      redirectUri,
      codeChallenge: url.searchParams.get("code_challenge") ?? "",
    });
    const callback = new URL(redirectUri);
    callback.searchParams.set("code", code);
    callback.searchParams.set("state", url.searchParams.get("state") ?? "");
    return callback.toString();
  }

  async function redeemCode(provider: SocialProvider, request: Request) {
    const form = new URLSearchParams(await request.text());
    const code = form.get("code") ?? "";
    const issued = codes.get(code);
    codes.delete(code);
    const verifier = form.get("code_verifier") ?? "";
    const challenge = base64url(await crypto.subtle.digest("SHA-256", encoder.encode(verifier)));
    const isValid =
      issued?.provider === provider &&
      issued.clientId === form.get("client_id") &&
      Boolean(form.get("client_secret")) &&
      issued.redirectUri === form.get("redirect_uri") &&
      issued.codeChallenge === challenge;
    return isValid ? issued : null;
  }

  async function idTokenFor(issued: IssuedCode): Promise<string> {
    const now = Math.floor(Date.now() / 1000);
    const header = base64url(encoder.encode(JSON.stringify({ alg: "RS256", kid: KEY_ID, typ: "JWT" })));
    const payload = base64url(
      encoder.encode(
        JSON.stringify({
          iss: "https://accounts.google.com",
          aud: issued.clientId,
          sub: issued.identity.id,
          email: issued.identity.email,
          email_verified: issued.identity.isEmailVerified,
          name: issued.identity.name,
          iat: now,
          exp: now + 3600,
        }),
      ),
    );
    const signature = await crypto.subtle.sign(
      "RSASSA-PKCS1-v1_5",
      keys.privateKey,
      encoder.encode(`${header}.${payload}`),
    );
    return `${header}.${payload}.${base64url(signature)}`;
  }

  function identityOf(request: Request) {
    const token = request.headers.get("authorization")?.replace(/^Bearer /i, "") ?? "";
    return accessTokens.get(token) ?? null;
  }

  async function issueTokens(provider: SocialProvider, request: Request): Promise<Response> {
    const issued = await redeemCode(provider, request);
    if (!issued) {
      return provider === "github" ? json({ error: "bad_verification_code" }) : json({ error: "invalid_grant" }, 400);
    }
    const accessToken = randomToken();
    accessTokens.set(accessToken, issued.identity);
    if (provider === "github") {
      return json({ access_token: accessToken, token_type: "bearer", scope: "read:user,user:email" });
    }
    return json({
      access_token: accessToken,
      token_type: "Bearer",
      expires_in: 3599,
      scope: "openid email profile",
      id_token: await idTokenFor(issued),
    });
  }

  const routes: Record<string, (request: Request, url: URL) => Response | Promise<Response>> = {
    "POST /login/oauth/access_token": (request) => issueTokens("github", request),
    "POST /token": (request) => issueTokens("google", request),
    "GET /user": (request) => {
      const identity = identityOf(request);
      if (!identity) {
        return json({ message: "Bad credentials" }, 401);
      }
      return json({
        id: Number(identity.id),
        login: identity.email.split("@")[0],
        name: identity.name,
        email: null,
        avatar_url: null,
      });
    },
    "GET /user/emails": (request) => {
      const identity = identityOf(request);
      if (!identity) {
        return json({ message: "Bad credentials" }, 401);
      }
      return json([{ email: identity.email, primary: true, verified: identity.isEmailVerified, visibility: null }]);
    },
    "GET /oauth2/v3/certs": async () => {
      const jwk = await crypto.subtle.exportKey("jwk", keys.publicKey);
      return json({ keys: [{ ...jwk, kid: KEY_ID, alg: "RS256", use: "sig" }] });
    },
  };

  async function handle(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const route = routes[`${request.method} ${url.pathname}`];
    return route ? route(request, url) : json({ error: "not_found" }, 404);
  }

  function routeProviderHosts(next: typeof fetch): typeof fetch {
    return (async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      const url = new URL(request.url);
      if (!PROVIDER_HOSTS.has(url.hostname)) {
        return next(request);
      }
      return handle(request);
    }) as typeof fetch;
  }

  return { authorize, routeProviderHosts };
}
