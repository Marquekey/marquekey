import { describe } from "bun:test";
import type { Deps } from "../context.ts";
import type { OutboundHttp } from "../outbound-http.ts";
import { encodeForm, type FormParams, httpStripe, STRIPE_API_VERSION, type StripeGateway } from "../stripe.ts";

const TEST_KEY = /^(sk|rk)_test_/;
const configured = process.env.STRIPE_TEST_SECRET_KEY ?? "";

if (configured !== "" && !TEST_KEY.test(configured)) {
  throw new Error("STRIPE_TEST_SECRET_KEY must be a Stripe test mode secret or restricted key; live keys are refused");
}

if (configured === "") {
  console.warn("skipping the tests against Stripe: STRIPE_TEST_SECRET_KEY is not set");
}

export const realStripeKey = configured;
export const describeRealStripe = describe.skipIf(configured === "");
export const REAL_PUBLIC_URL = "https://example.com/marquekey-stripe-tests";

export interface StripeLedger {
  endpoints: Set<string>;
  portalConfigurations: Set<string>;
  customers: Set<string>;
  checkoutSessions: Set<string>;
}

export function newLedger(): StripeLedger {
  return { endpoints: new Set(), portalConfigurations: new Set(), customers: new Set(), checkoutSessions: new Set() };
}

export function recordingStripe(outbound: OutboundHttp, ledger: StripeLedger): StripeGateway {
  const gateway = httpStripe(outbound);
  const kept =
    <T extends { id: string }>(ids: Set<string>) =>
    (created: T) => {
      ids.add(created.id);
      return created;
    };
  return {
    ...gateway,
    client: (auth) => {
      const client = gateway.client(auth);
      return {
        ...client,
        createWebhookEndpoint: (params, key) => client.createWebhookEndpoint(params, key).then(kept(ledger.endpoints)),
        createBillingPortalConfiguration: (params, key) =>
          client.createBillingPortalConfiguration(params, key).then(kept(ledger.portalConfigurations)),
        createCustomer: (params, key) => client.createCustomer(params, key).then(kept(ledger.customers)),
        createCheckoutSession: (params, key) =>
          client.createCheckoutSession(params, key).then(kept(ledger.checkoutSessions)),
      };
    },
  };
}

export function withRealPublicUrl(deps: Deps): Deps {
  return { ...deps, config: { ...deps.config, MARQUEKEY_PUBLIC_URL: REAL_PUBLIC_URL } };
}

export interface StripeAnswer {
  status: number;
  body: Record<string, unknown>;
}

export async function stripeRest(
  method: "GET" | "POST" | "DELETE",
  path: string,
  params: FormParams = {},
): Promise<StripeAnswer> {
  const form = encodeForm(params).join("&");
  const query = method === "POST" || form === "" ? "" : `?${form}`;
  const response = await fetch(`https://api.stripe.com${path}${query}`, {
    method,
    headers: {
      authorization: `Bearer ${realStripeKey}`,
      "stripe-version": STRIPE_API_VERSION,
      ...(method === "POST" ? { "content-type": "application/x-www-form-urlencoded" } : {}),
    },
    body: method === "POST" ? form : undefined,
  });
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

async function orphanEndpoints(): Promise<string[]> {
  const listed = await stripeRest("GET", "/v1/webhook_endpoints", { limit: 100 });
  const data = (listed.body.data ?? []) as { id: string; url: string }[];
  return data.filter((endpoint) => endpoint.url.startsWith(REAL_PUBLIC_URL)).map((endpoint) => endpoint.id);
}

function settled(answer: StripeAnswer, accepted: readonly number[], what: string) {
  if (!accepted.includes(answer.status)) {
    throw new Error(`cleaning up ${what} in Stripe answered ${answer.status}`);
  }
}

export async function cleanUpStripe(ledger: StripeLedger) {
  const endpoints = new Set([...ledger.endpoints, ...(await orphanEndpoints())]);
  for (const id of endpoints) {
    settled(await stripeRest("DELETE", `/v1/webhook_endpoints/${id}`), [200, 404], `webhook endpoint ${id}`);
  }
  for (const id of ledger.checkoutSessions) {
    const session = await stripeRest("GET", `/v1/checkout/sessions/${id}`);
    if (session.body.status === "open") {
      settled(await stripeRest("POST", `/v1/checkout/sessions/${id}/expire`), [200], `checkout session ${id}`);
    }
  }
  for (const id of ledger.customers) {
    settled(await stripeRest("DELETE", `/v1/customers/${id}`), [200, 404], `customer ${id}`);
  }
  for (const id of ledger.portalConfigurations) {
    const configuration = await stripeRest("GET", `/v1/billing_portal/configurations/${id}`);
    if (configuration.body.is_default === true) {
      continue;
    }
    settled(
      await stripeRest("POST", `/v1/billing_portal/configurations/${id}`, { active: false }),
      [200],
      `portal configuration ${id}`,
    );
  }
  const left = await orphanEndpoints();
  if (left.length > 0) {
    throw new Error(`webhook endpoints left in Stripe: ${left.join(", ")}`);
  }
}
