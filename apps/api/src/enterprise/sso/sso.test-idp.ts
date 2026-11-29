import { exportJWK, generateKeyPair, SignJWT } from "jose";

export interface IdpLogin {
  sub: string;
  email?: string | undefined;
  claims?: Record<string, unknown>;
  token?: { alg?: "RS256" | "ES256" | "HS256" | "none"; isForeignKey?: boolean };
  authTime?: Date;
  ignoresPrompt?: boolean;
}

interface PendingCode {
  login: IdpLogin;
  nonce: string | null;
  challenge: string;
  redirectUri: string;
  isFreshLogin: boolean;
}

function base64url(value: string | Uint8Array): string {
  return Buffer.from(value).toString("base64url");
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

export async function createTestIdp(options: { issuer: string; now: () => Date }) {
  const issuer = options.issuer;
  const clientId = "test-client";
  const clientSecret = base64url(crypto.getRandomValues(new Uint8Array(24)));
  const signing = await generateKeyPair("RS256", { extractable: true });
  const foreign = await generateKeyPair("RS256");
  const jwk = { ...(await exportJWK(signing.publicKey)), kid: "idp-key-1", alg: "RS256", use: "sig" };
  const elliptic = await generateKeyPair("ES256", { extractable: true });
  const ecJwk = { ...(await exportJWK(elliptic.publicKey)), kid: "idp-key-ec", alg: "ES256", use: "sig" };
  const codes = new Map<string, PendingCode>();
  const requests: string[] = [];

  async function idToken(code: PendingCode): Promise<string> {
    const now = Math.floor(options.now().getTime() / 1000);
    const authTime = code.isFreshLogin ? now : Math.floor((code.login.authTime ?? options.now()).getTime() / 1000);
    const claims: Record<string, unknown> = {
      iss: issuer,
      sub: code.login.sub,
      aud: clientId,
      iat: now,
      exp: now + 300,
      auth_time: authTime,
      ...(code.nonce ? { nonce: code.nonce } : {}),
      ...(code.login.email ? { email: code.login.email, email_verified: true, name: "Idp Person" } : {}),
      ...code.login.claims,
    };
    const payload = Object.fromEntries(Object.entries(claims).filter(([, value]) => value !== undefined));
    const alg = code.login.token?.alg ?? "RS256";
    if (alg === "none") {
      return `${base64url(JSON.stringify({ alg: "none" }))}.${base64url(JSON.stringify(payload))}.`;
    }
    if (alg === "HS256") {
      return new SignJWT(payload).setProtectedHeader({ alg: "HS256" }).sign(new TextEncoder().encode(clientSecret));
    }
    if (alg === "ES256") {
      return new SignJWT(payload).setProtectedHeader({ alg: "ES256", kid: ecJwk.kid }).sign(elliptic.privateKey);
    }
    const key = code.login.token?.isForeignKey ? foreign.privateKey : signing.privateKey;
    return new SignJWT(payload).setProtectedHeader({ alg: "RS256", kid: jwk.kid }).sign(key);
  }

  async function token(request: Request): Promise<Response> {
    const form = new URLSearchParams(await request.text());
    const basic = request.headers.get("authorization")?.replace(/^Basic /, "") ?? "";
    const [basicId, basicSecret] = Buffer.from(basic, "base64").toString().split(":").map(decodeURIComponent);
    const isClient =
      (basicId === clientId && basicSecret === clientSecret) ||
      (form.get("client_id") === clientId && form.get("client_secret") === clientSecret);
    const code = codes.get(form.get("code") ?? "");
    codes.delete(form.get("code") ?? "");
    const verifier = form.get("code_verifier") ?? "";
    if (!isClient || !code || code.redirectUri !== form.get("redirect_uri")) {
      return json({ error: "invalid_grant" }, 400);
    }
    const challenge = base64url(
      new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))),
    );
    if (challenge !== code.challenge) {
      return json({ error: "invalid_grant", error_description: "PKCE" }, 400);
    }
    return json({
      access_token: base64url(crypto.getRandomValues(new Uint8Array(16))),
      token_type: "Bearer",
      expires_in: 300,
      id_token: await idToken(code),
    });
  }

  return {
    issuer,
    clientId,
    clientSecret,
    requests,
    authorize(location: string, login: IdpLogin): string {
      const url = new URL(location);
      const redirectUri = url.searchParams.get("redirect_uri") ?? "";
      if (url.searchParams.get("client_id") !== clientId || url.searchParams.get("code_challenge_method") !== "S256") {
        throw new Error(`the test IdP got an invalid authorization request: ${location}`);
      }
      const code = base64url(crypto.getRandomValues(new Uint8Array(16)));
      codes.set(code, {
        login,
        nonce: url.searchParams.get("nonce"),
        challenge: url.searchParams.get("code_challenge") ?? "",
        redirectUri,
        isFreshLogin:
          !login.ignoresPrompt && url.searchParams.get("prompt") === "login" && url.searchParams.get("max_age") === "0",
      });
      const callback = new URL(redirectUri);
      callback.searchParams.set("code", code);
      callback.searchParams.set("state", url.searchParams.get("state") ?? "");
      callback.searchParams.set("iss", issuer);
      return callback.toString();
    },
    async handle(request: Request): Promise<Response> {
      const url = new URL(request.url);
      requests.push(`${request.method} ${url.pathname}`);
      const base = new URL(issuer);
      const path = url.pathname.slice(base.pathname.replace(/\/$/, "").length);
      if (path === "/.well-known/openid-configuration") {
        return json({
          issuer,
          authorization_endpoint: `${issuer.replace(/\/$/, "")}/authorize`,
          token_endpoint: `${issuer.replace(/\/$/, "")}/token`,
          jwks_uri: `${issuer.replace(/\/$/, "")}/jwks`,
          response_types_supported: ["code"],
          subject_types_supported: ["public"],
          id_token_signing_alg_values_supported: ["RS256", "ES256", "HS256"],
          token_endpoint_auth_methods_supported: ["client_secret_basic", "client_secret_post"],
          code_challenge_methods_supported: ["S256"],
          authorization_response_iss_parameter_supported: true,
        });
      }
      if (path === "/jwks") {
        return json({ keys: [jwk, ecJwk] });
      }
      if (path === "/token" && request.method === "POST") {
        return token(request);
      }
      return json({ error: "not_found" }, 404);
    },
  };
}

export type TestIdp = Awaited<ReturnType<typeof createTestIdp>>;
