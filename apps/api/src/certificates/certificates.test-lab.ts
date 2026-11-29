import { z } from "zod";
import type { Deps } from "../infra/context.ts";
import { createTestCa } from "../infra/outbound-http.test-ca.ts";
import type { Dns01Publisher } from "./certificates.acme.ts";

const JwsSchema = z.object({ protected: z.string(), payload: z.string(), signature: z.string() });
const ProtectedSchema = z.object({
  alg: z.string(),
  jwk: z.object({ crv: z.string(), kty: z.string(), x: z.string(), y: z.string() }).optional(),
});
const AccountInputSchema = z.object({ externalAccountBinding: z.object({ protected: z.string() }).optional() });
const OrderInputSchema = z.object({
  identifiers: z.array(z.object({ type: z.string(), value: z.string() })),
  replaces: z.string().optional(),
});

interface FakeOrder {
  name: string;
  replaces: string | null;
  token: string;
  validated: "pending" | "valid" | "invalid";
  status: "pending" | "valid" | "invalid";
  certificate: string | null;
}

type Handler = (request: Request) => Promise<Response>;

interface LabHarness {
  app: { request: (path: string, init: RequestInit) => Response | Promise<Response> };
  clock: { now: () => Date };
  deps: Deps;
}

async function checkSignature(
  jws: z.infer<typeof JwsSchema>,
  alg: string,
  jwk: { crv: string; kty: string; x: string; y: string } | null,
) {
  const signature = Buffer.from(jws.signature, "base64url");
  if (!jwk || alg !== "ES384") {
    return { alg, bytes: signature.length, valid: false };
  }
  const key = await crypto.subtle.importKey("jwk", jwk, { name: "ECDSA", namedCurve: "P-384" }, false, ["verify"]);
  const valid = await crypto.subtle.verify(
    { name: "ECDSA", hash: "SHA-384" },
    key,
    signature,
    new TextEncoder().encode(`${jws.protected}.${jws.payload}`),
  );
  return { alg, bytes: signature.length, valid };
}

export async function createCertificatesLab(harness: LabHarness) {
  const root = await createTestCa("Fake ACME Root");
  const issuing = await root.intermediate("Fake ACME Issuing CA");
  const routes = new Map<string, Handler>();
  const txt = new Map<string, string>();
  let nonce = 0;

  const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json", "replay-nonce": `n${++nonce}`, ...headers },
    });

  function fakeAcme(host: string, requiresEab: boolean) {
    const base = `https://${host}`;
    const acme = {
      directoryUrl: `${base}/directory`,
      orders: [] as FakeOrder[],
      accounts: 0,
      eabKeyIds: [] as string[],
      thumbprint: "",
      lifetimeDays: 90,
      renewalWindow: null as { start: Date; end: Date } | null,
      rateLimitedSeconds: null as number | null,
      failsWith: null as string | null,
      accountJwk: null as { crv: string; kty: string; x: string; y: string } | null,
      signatures: [] as { alg: string; bytes: number; valid: boolean }[],
      csrs: [] as string[],
    };
    const orderView = (index: number) => {
      const order = acme.orders[index];
      return {
        status: order?.status ?? "invalid",
        authorizations: [`${base}/authz/${index}`],
        finalize: `${base}/finalize/${index}`,
        ...(order?.certificate ? { certificate: `${base}/cert/${index}` } : {}),
      };
    };
    const authorizationView = (index: number) => {
      const order = acme.orders[index];
      const name = order?.name ?? "";
      const isWildcard = name.startsWith("*.");
      return {
        status: order?.validated ?? "invalid",
        identifier: { type: "dns", value: isWildcard ? name.slice(2) : name },
        challenges: [
          { type: isWildcard ? "dns-01" : "http-01", url: `${base}/challenge/${index}`, token: order?.token ?? "" },
        ],
      };
    };
    // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: one branch per endpoint of the fake ACME server, in the order of RFC 8555
    routes.set(host, async (request) => {
      const url = new URL(request.url);
      const [, kind = "", first = "0"] = url.pathname.split("/");
      const index = Number(first);
      if (kind === "directory") {
        return json({
          newNonce: `${base}/nonce`,
          newAccount: `${base}/account`,
          newOrder: `${base}/order`,
          renewalInfo: `${base}/renewal-info`,
        });
      }
      if (kind === "nonce") {
        return new Response(null, { status: 200, headers: { "replay-nonce": `n${++nonce}` } });
      }
      if (kind === "renewal-info") {
        const window = acme.renewalWindow;
        return window
          ? json({ suggestedWindow: { start: window.start.toISOString(), end: window.end.toISOString() } })
          : json({ type: "urn:ietf:params:acme:error:malformed" }, 404);
      }
      const jws = JwsSchema.parse(await request.json());
      const header = ProtectedSchema.parse(JSON.parse(Buffer.from(jws.protected, "base64url").toString()));
      const payload: unknown = jws.payload ? JSON.parse(Buffer.from(jws.payload, "base64url").toString()) : null;
      acme.accountJwk = header.jwk ?? acme.accountJwk;
      acme.signatures.push(await checkSignature(jws, header.alg, acme.accountJwk));
      if (kind === "account") {
        const binding = AccountInputSchema.parse(payload).externalAccountBinding;
        if (requiresEab && !binding) {
          return json({ type: "urn:ietf:params:acme:error:externalAccountRequired" }, 400);
        }
        if (binding) {
          acme.eabKeyIds.push(
            z.object({ kid: z.string() }).parse(JSON.parse(Buffer.from(binding.protected, "base64url").toString())).kid,
          );
        }
        const { crv, kty, x, y } = header.jwk ?? { crv: "", kty: "", x: "", y: "" };
        const digest = await crypto.subtle.digest(
          "SHA-256",
          new TextEncoder().encode(JSON.stringify({ crv, kty, x, y })),
        );
        acme.thumbprint = Buffer.from(digest).toString("base64url");
        acme.accounts += 1;
        return json({ status: "valid" }, 201, { location: `${base}/account/1` });
      }
      if (kind === "order" && url.pathname === "/order") {
        if (acme.failsWith) {
          return json({ type: `urn:ietf:params:acme:error:${acme.failsWith}`, detail: "failing" }, 400);
        }
        if (acme.rateLimitedSeconds !== null) {
          return json({ type: "urn:ietf:params:acme:error:rateLimited", detail: "too many certificates" }, 429, {
            "retry-after": String(acme.rateLimitedSeconds),
          });
        }
        const input = OrderInputSchema.parse(payload);
        acme.orders.push({
          name: input.identifiers[0]?.value ?? "",
          replaces: input.replaces ?? null,
          token: crypto.randomUUID().replaceAll("-", ""),
          validated: "pending",
          status: "pending",
          certificate: null,
        });
        return json(orderView(acme.orders.length - 1), 201, { location: `${base}/order/${acme.orders.length - 1}` });
      }
      const order = acme.orders[index];
      if (!order) {
        return json({ type: "urn:ietf:params:acme:error:malformed" }, 404);
      }
      if (kind === "challenge") {
        const expected = `${order.token}.${acme.thumbprint}`;
        if (order.name.startsWith("*.")) {
          const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(expected));
          const value = Buffer.from(digest).toString("base64url");
          order.validated = txt.get(`_acme-challenge.${order.name.slice(2)}`) === value ? "valid" : "invalid";
          return json({ status: "processing" });
        }
        const answer = await harness.app.request(`/.well-known/acme-challenge/${order.token}`, {
          headers: { host: order.name },
        });
        order.validated = (await answer.text()) === expected ? "valid" : "invalid";
        return json({ status: "processing" });
      }
      if (kind === "finalize") {
        acme.csrs.push(z.object({ csr: z.string() }).parse(payload).csr);
        const notBefore = harness.clock.now();
        const notAfter = new Date(notBefore.getTime() + acme.lifetimeDays * 86_400_000);
        const leaf = await issuing.issue(order.name, { names: [order.name], notBefore, notAfter });
        order.status = order.validated === "valid" ? "valid" : "invalid";
        order.certificate = order.status === "valid" ? `${leaf.cert}${issuing.certificate}` : null;
        return json(orderView(index));
      }
      if (kind === "cert") {
        return new Response(order.certificate, {
          headers: { "content-type": "application/pem-certificate-chain", "replay-nonce": `n${++nonce}` },
        });
      }
      return kind === "authz" ? json(authorizationView(index)) : json(orderView(index));
    });
    return acme;
  }

  const primary = fakeAcme("acme.test", false);
  const fallback = fakeAcme("fallback-acme.test", true);

  const dns01: Dns01Publisher = {
    publishTxt: async (name, value) => {
      txt.set(name, value);
    },
    clearTxt: async (name) => {
      txt.delete(name);
    },
  };

  const deps: Deps = {
    ...harness.deps,
    outbound: {
      ...harness.deps.outbound,
      fetch: async (input, init) => {
        const request = new Request(input, init as RequestInit);
        const handler = routes.get(new URL(request.url).hostname);
        if (!handler) {
          throw new Error(`no fake server for ${request.url}`);
        }
        return handler(request);
      },
    },
  };

  return { primary, fallback, dns01, deps, txt, root };
}
