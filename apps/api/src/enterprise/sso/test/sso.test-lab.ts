import { expect } from "bun:test";
import { domains } from "@marquekey/db/domains";
import { rateLimits } from "@marquekey/db/rate-limits";
import { fixtureId, seededRandom } from "@marquekey/db/testing/fixtures";
import type { Role } from "@marquekey/platform/roles";
import { createAuthRuntime } from "../../../infra/auth.ts";
import { AUTHZ_MATRIX } from "../../../infra/authz.registry.ts";
import { CLIENT_IP_HEADER } from "../../../infra/client-ip.ts";
import type { App, Deps } from "../../../infra/context.ts";
import { OutboundError, type OutboundHttp } from "../../../infra/outbound-http.ts";
import { ROUTE_MODULES } from "../../../infra/routes.registry.ts";
import type { Harness, TestPrincipal, TestUser } from "../../../infra/testing.ts";
import { createTestIdp, type IdpLogin } from "../sso.test-idp.ts";
import { createTestSamlIdp, type SamlLogin, type SamlTamper } from "../sso.test-saml-idp.ts";

const PUBLIC_URL = "http://localhost";
const random = seededRandom("sso:lab");

export interface ConnectionView {
  id: string;
  status: string;
  isTested: boolean;
  domains: { id: string; hostname: string }[];
}

export interface LabResponse<T = unknown> {
  status: number;
  headers: Headers;
  body: T;
  text: string;
}

type Handler = (request: Request) => Response | Promise<Response>;

let ipCounter = 0;

export function nextIp(): string {
  ipCounter += 1;
  return `198.51.${Math.floor(ipCounter / 250) % 250}.${(ipCounter % 250) + 1}`;
}

export class LabBrowser {
  readonly cookies = new Map<string, string>();
  private readonly app: App;
  private readonly publicUrl: string;
  private readonly requestBase: string;

  constructor(app: App, publicUrl = PUBLIC_URL) {
    this.app = app;
    this.publicUrl = publicUrl;
    this.requestBase = `http://${new URL(publicUrl).host}`;
  }

  async request<T = unknown>(
    method: string,
    path: string,
    options: { body?: unknown; form?: Record<string, string>; headers?: Record<string, string>; ip?: string } = {},
  ): Promise<LabResponse<T>> {
    const cookie = [...this.cookies].map(([name, value]) => `${name}=${value}`).join("; ");
    const headers: Record<string, string> = {
      origin: this.publicUrl,
      [CLIENT_IP_HEADER]: options.ip ?? nextIp(),
      ...(cookie && { cookie }),
      ...(options.body !== undefined && { "content-type": "application/json" }),
      ...(options.form !== undefined && { "content-type": "application/x-www-form-urlencoded" }),
      ...options.headers,
    };
    const json = options.body === undefined ? undefined : JSON.stringify(options.body);
    const payload = options.form === undefined ? json : new URLSearchParams(options.form).toString();
    const response = await this.app.request(`${this.requestBase}${path}`, { method, headers, body: payload });
    for (const setCookie of response.headers.getSetCookie()) {
      const [pair = ""] = setCookie.split(";");
      const separator = pair.indexOf("=");
      const name = pair.slice(0, separator);
      const value = pair.slice(separator + 1);
      if (/max-age=0/i.test(setCookie) || value === "") {
        this.cookies.delete(name);
      } else {
        this.cookies.set(name, value);
      }
    }
    const text = await response.text();
    let body: unknown = text;
    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      body = text;
    }
    return { status: response.status, headers: response.headers, body: body as T, text };
  }
}

export function errorOf(response: { headers: Headers }): string | null {
  const location = response.headers.get("location") ?? "";
  return location.startsWith("/dashboard/sso/error") ? new URL(location, PUBLIC_URL).searchParams.get("error") : null;
}

export function createSsoWorld(harness: Harness, overrides: Partial<Deps> = {}) {
  const routes = new Map<string, Handler>();
  const outbound: OutboundHttp = {
    network: harness.deps.outbound.network,
    allowsPlainHttp: () => false,
    checkTarget: async () => {},
    fetch: async (input, init) => {
      const url = new URL(String(input));
      const handler = routes.get(url.host);
      if (!handler) {
        throw new OutboundError("unreachable", `no route to ${url.host}`);
      }
      const body = init?.body;
      return handler(
        new Request(url, {
          method: init?.method ?? "GET",
          ...(init?.headers ? { headers: init.headers } : {}),
          ...(body !== undefined && body !== null ? { body: body as BodyInit } : {}),
        }),
      );
    },
  };
  return worldOver(harness, outbound, routes, overrides);
}

export interface LogEntry {
  event: string;
  fields: Record<string, unknown>;
}

export function worldOver(
  harness: Harness,
  outbound: OutboundHttp,
  routes = new Map<string, Handler>(),
  overrides: Partial<Deps> = {},
) {
  const logs: LogEntry[] = [];
  const base = {
    ...harness.apiDeps,
    outbound,
    log: (event: string, fields: Record<string, unknown> = {}) => {
      logs.push({ event, fields });
    },
    ...overrides,
  };
  const deps: Deps = { ...base, auth: createAuthRuntime(base) };
  const app = harness.withRoutes(ROUTE_MODULES, AUTHZ_MATRIX, deps).app;

  function browser() {
    return new LabBrowser(app, harness.config.MARQUEKEY_PUBLIC_URL);
  }

  async function signedIn(principal: TestPrincipal, user?: Pick<TestUser, "userId">): Promise<LabBrowser> {
    const headers = await harness.credentialHeaders({ ...principal, ...(user ? { userId: user.userId } : {}) });
    const client = browser();
    for (const part of (headers.cookie ?? "").split(";")) {
      const separator = part.indexOf("=");
      if (separator > 0) {
        client.cookies.set(part.slice(0, separator).trim(), part.slice(separator + 1));
      }
    }
    return client;
  }

  async function resetRateLimits() {
    await harness.db.delete(rateLimits);
  }

  return { deps, app, routes, logs, browser, signedIn, resetRateLimits };
}

export type SsoWorld = ReturnType<typeof worldOver>;

export async function createSsoLab(
  harness: Harness,
  world: SsoWorld,
  options: { slug: string; host?: string; issuer?: string },
) {
  const host = options.host ?? `idp.${options.slug}.test`;
  const idp = await createTestIdp({ issuer: options.issuer ?? `https://${host}`, now: harness.clock.now });
  world.routes.set(host, idp.handle);
  const vendorId = fixtureId(random, "ven_");
  const owner = await harness.createUser({ vendorId, role: "owner" });
  const domainId = fixtureId(random, "dom_");
  await harness.db.insert(domains).values({
    id: domainId,
    vendorId,
    hostname: `${options.slug}.test`,
    verificationToken: `marquekey-verify=${domainId}`,
    verifiedAt: harness.clock.now(),
  });
  const ownerPrincipal: TestPrincipal = { vendorId, mode: "test", resellerId: null, role: "owner" };

  async function ownerBrowser() {
    return world.signedIn(ownerPrincipal, owner);
  }

  async function member(role: Role, extra: Partial<TestPrincipal> = {}) {
    const user = await harness.createUser({ vendorId, role });
    return { user, browser: await world.signedIn({ ...ownerPrincipal, role, ...extra }, user) };
  }

  async function start(
    client: LabBrowser,
    body: { connectionId: string; purpose: "login" | "test" | "reauth"; returnPath?: string },
  ) {
    const response = await client.request<{ url?: string }>("POST", "/v1/auth/sso/start", { body });
    return { response, location: response.body?.url ?? "" };
  }

  async function callback(client: LabBrowser, callbackUrl: string) {
    const url = new URL(callbackUrl);
    return client.request("GET", `${url.pathname}${url.search}`);
  }

  async function login(
    client: LabBrowser,
    connectionId: string,
    person: IdpLogin,
    purpose: "login" | "test" | "reauth" = "login",
    returnPath?: string,
  ) {
    const started = await start(client, { connectionId, purpose, ...(returnPath ? { returnPath } : {}) });
    expect(started.response.status, started.response.text).toBe(200);
    return callback(client, idp.authorize(started.location, person));
  }

  async function createConnection(client: LabBrowser, body: Record<string, unknown> = {}) {
    return client.request<ConnectionView>("POST", "/v1/sso/connections", {
      body: {
        protocol: "oidc",
        name: `${options.slug} SSO`,
        issuer: idp.issuer,
        clientId: idp.clientId,
        clientSecret: idp.clientSecret,
        domainIds: [domainId],
        ...body,
      },
    });
  }

  async function activeConnection(body: Record<string, unknown> = {}) {
    const client = await ownerBrowser();
    const created = await createConnection(client, body);
    expect(created.status, created.text).toBe(201);
    const tested = await login(
      client,
      created.body.id,
      { sub: "owner-test", email: `tester@${options.slug}.test` },
      "test",
    );
    expect(tested.status, tested.text).toBe(302);
    const activated = await client.request<ConnectionView>("POST", `/v1/sso/connections/${created.body.id}/activate`);
    expect(activated.status, activated.text).toBe(200);
    return { client, connection: activated.body };
  }

  return {
    idp,
    vendorId,
    owner,
    ownerPrincipal,
    domainId,
    ownerBrowser,
    member,
    start,
    callback,
    login,
    createConnection,
    activeConnection,
  };
}

export async function createSamlLab(harness: Harness, world: SsoWorld, options: { slug: string; host?: string }) {
  const host = options.host ?? `saml.${options.slug}.test`;
  const lab = await createSsoLab(harness, world, { slug: options.slug, host: `oidc.${host}` });
  const idp = await createTestSamlIdp({ host, now: harness.clock.now });
  world.routes.set(host, idp.handle);

  async function createConnection(client: LabBrowser, body: Record<string, unknown> = {}) {
    return client.request<ConnectionView>("POST", "/v1/sso/connections", {
      body: {
        protocol: "saml",
        name: `${options.slug} SAML`,
        idpMetadataXml: idp.metadataXml(),
        domainIds: [lab.domainId],
        ...body,
      },
    });
  }

  async function post(client: LabBrowser, answer: ReturnType<typeof idp.respond>) {
    return client.request("POST", new URL(answer.acsUrl).pathname, {
      form: answer.form,
      headers: { origin: new URL(idp.ssoUrl).origin },
    });
  }

  async function login(
    client: LabBrowser,
    connectionId: string,
    person: SamlLogin,
    flow: { purpose?: "login" | "test" | "reauth"; returnPath?: string; tamper?: SamlTamper } = {},
  ) {
    const started = await lab.start(client, {
      connectionId,
      purpose: flow.purpose ?? "login",
      ...(flow.returnPath ? { returnPath: flow.returnPath } : {}),
    });
    expect(started.response.status, started.response.text).toBe(200);
    const posted = await post(client, idp.respond(started.location, person, flow.tamper));
    const location = posted.headers.get("location") ?? "";
    if (!location.startsWith("/v1/auth/sso/saml/complete/")) {
      return posted;
    }
    return client.request("GET", location);
  }

  async function activeConnection(body: Record<string, unknown> = {}) {
    const client = await lab.ownerBrowser();
    const created = await createConnection(client, body);
    expect(created.status, created.text).toBe(201);
    const tested = await login(
      client,
      created.body.id,
      { nameId: "owner-test", email: `tester@${options.slug}.test` },
      { purpose: "test" },
    );
    expect(tested.status, tested.text).toBe(302);
    const activated = await client.request<ConnectionView>("POST", `/v1/sso/connections/${created.body.id}/activate`);
    expect(activated.status, activated.text).toBe(200);
    return { client, connection: activated.body };
  }

  return { ...lab, idp, createConnection, post, login, activeConnection };
}
