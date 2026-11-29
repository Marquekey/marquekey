import { expect, test } from "bun:test";
import { PLATFORM_STRIPE_API } from "../cloud-billing/cloud-billing.stripe.ts";
import { AppError } from "./errors.ts";
import type { OutboundHttp } from "./outbound-http.ts";
import {
  encodeForm,
  httpStripe,
  STRIPE_API_VERSION,
  STRIPE_BASES,
  StripeApiError,
  signWebhookPayload,
  verifyWebhookSignature,
} from "./stripe.ts";

function headersOf(init: HeadersInit | undefined): Record<string, string> {
  const headers: Record<string, string> = {};
  new Headers(init).forEach((value, key) => {
    headers[key] = value;
  });
  return headers;
}

interface Sent {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string | undefined;
}

function recordingOutbound(answer: (sent: Sent) => Response): { outbound: OutboundHttp; sent: Sent[] } {
  const sent: Sent[] = [];
  const outbound = {
    fetch: async (input: string | URL, init?: { method?: string; headers?: HeadersInit; body?: unknown }) => {
      const request: Sent = {
        url: String(input),
        method: init?.method ?? "GET",
        headers: headersOf(init?.headers),
        body: typeof init?.body === "string" ? init.body : undefined,
      };
      sent.push(request);
      return answer(request);
    },
  } as unknown as OutboundHttp;
  return { outbound, sent };
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

test("nested params are encoded the way Stripe reads forms", () => {
  expect(
    encodeForm({
      enabled_events: ["a.b", "c.d"],
      features: { subscription_update: { enabled: false } },
      skip: undefined,
    }),
  ).toEqual([
    "enabled_events%5B0%5D=a.b",
    "enabled_events%5B1%5D=c.d",
    "features%5Bsubscription_update%5D%5Benabled%5D=false",
  ]);
});

test("every request carries the key, the pinned API version, the account and the idempotency key", async () => {
  const { outbound, sent } = recordingOutbound(() => json(200, { id: "we_1", secret: "whsec_1" }));
  const client = httpStripe(outbound).client({ secretKey: "rk_test_abc", account: "acct_1" });
  await client.createWebhookEndpoint({ url: "https://example.test/hook" }, "idem-1");
  expect(sent[0]).toEqual({
    url: "https://api.stripe.com/v1/webhook_endpoints",
    method: "POST",
    headers: {
      authorization: "Bearer rk_test_abc",
      "stripe-version": STRIPE_API_VERSION,
      "content-type": "application/x-www-form-urlencoded",
      "stripe-account": "acct_1",
      "idempotency-key": "idem-1",
    },
    body: "url=https%3A%2F%2Fexample.test%2Fhook",
  });
});

test("a probe returns the status without throwing and reads go in the query", async () => {
  const { outbound, sent } = recordingOutbound(() => json(403, { error: { message: "no permission" } }));
  const status = await httpStripe(outbound).client({ secretKey: "rk_test_abc" }).probe("GET", "/v1/charges", {
    limit: 1,
  });
  expect(status).toBe(403);
  expect(sent[0]?.url).toBe("https://api.stripe.com/v1/charges?limit=1");
});

test("errors keep the status and the code, a missing endpoint on delete is fine and the network is status 0", async () => {
  const missing = recordingOutbound(() => json(404, { error: { code: "resource_missing", message: "gone" } }));
  await httpStripe(missing.outbound).client({ secretKey: "rk_test_abc" }).deleteWebhookEndpoint("we_1");
  const denied = recordingOutbound(() => json(401, { error: { message: "Invalid API Key" } }));
  const failure = await httpStripe(denied.outbound)
    .client({ secretKey: "rk_test_abc" })
    .retrieveAccount()
    .catch((error: unknown) => error);
  expect(failure).toBeInstanceOf(StripeApiError);
  expect((failure as StripeApiError).status).toBe(401);
  const down = {
    fetch: async () => {
      throw new Error("connect ECONNREFUSED");
    },
  } as unknown as OutboundHttp;
  const offline = await httpStripe(down)
    .client({ secretKey: "rk_test_abc" })
    .retrieveAccount()
    .catch((error: unknown) => error);
  expect((offline as StripeApiError).status).toBe(0);
});

test("the OAuth code exchange posts to Connect and reads the account and its mode", async () => {
  const { outbound, sent } = recordingOutbound(() => json(200, { stripe_user_id: "acct_9", livemode: false }));
  const grant = await httpStripe(outbound).exchangeOAuthCode("sk_test_platform", "ac_1");
  expect(grant).toEqual({ accountId: "acct_9", livemode: false });
  expect([sent[0]?.url, sent[0]?.body]).toEqual([
    "https://connect.stripe.com/oauth/token",
    "grant_type=authorization_code&code=ac_1",
  ]);
  const refused = recordingOutbound(() => json(400, { error: "invalid_grant", error_description: "expired" }));
  const error = await httpStripe(refused.outbound)
    .exchangeOAuthCode("sk_test_platform", "ac_2")
    .catch((caught: unknown) => caught);
  expect([(error as StripeApiError).status, (error as StripeApiError).code]).toEqual([400, "invalid_grant"]);
});

const EVENT = JSON.stringify({
  id: "evt_1",
  type: "invoice.paid",
  created: 1,
  livemode: false,
  data: { object: { id: "in_1" } },
});

test("a webhook signed with any current secret within five minutes verifies", () => {
  const now = new Date("2026-01-01T00:00:00Z");
  const header = signWebhookPayload("whsec_new", EVENT, now);
  expect(verifyWebhookSignature(EVENT, header, ["whsec_old", "whsec_new"], now).id).toBe("evt_1");
  expect(verifyWebhookSignature(EVENT, header, ["whsec_new"], new Date(now.getTime() + 300_000)).type).toBe(
    "invoice.paid",
  );
});

test("a wrong secret, an old timestamp, a changed body or a malformed event is invalid_webhook_signature", () => {
  const now = new Date("2026-01-01T00:00:00Z");
  const header = signWebhookPayload("whsec_new", EVENT, now);
  const failures = [
    () => verifyWebhookSignature(EVENT, header, ["whsec_other"], now),
    () => verifyWebhookSignature(EVENT, header, ["whsec_new"], new Date(now.getTime() + 301_000)),
    () => verifyWebhookSignature(`${EVENT} `, header, ["whsec_new"], now),
    () => verifyWebhookSignature(EVENT, undefined, ["whsec_new"], now),
    () => verifyWebhookSignature("{}", signWebhookPayload("whsec_new", "{}", now), ["whsec_new"], now),
  ];
  for (const failure of failures) {
    let caught: unknown;
    try {
      failure();
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(AppError);
    expect((caught as AppError).code).toBe("invalid_webhook_signature");
  }
});

test("invoice lists and their lines are read page by page", async () => {
  const line = (id: string) => ({ id, amount: 100, period: { start: 1, end: 2 } });
  const invoice = (id: string, lines: unknown[], hasMore: boolean) => ({
    id,
    status: "paid",
    metadata: {},
    amount_due: 0,
    parent: null,
    lines: { data: lines, has_more: hasMore },
  });
  const { outbound, sent } = recordingOutbound((request) => {
    const url = new URL(request.url);
    if (url.pathname === "/v1/invoices/in_2/lines") {
      return url.searchParams.get("starting_after") === null
        ? json(200, { data: [line("il_1"), line("il_2")], has_more: true })
        : json(200, { data: [line("il_3")], has_more: false });
    }
    return url.searchParams.get("starting_after") === null
      ? json(200, { data: [invoice("in_1", [line("il_0")], false)], has_more: true })
      : json(200, { data: [invoice("in_2", [line("il_1")], true)], has_more: false });
  });
  const client = httpStripe(outbound).client({ secretKey: "rk_test_abc" });
  const invoices = await client.listSubscriptionInvoices("sub_1", 1_700_000_000);
  expect(invoices.map((entry) => [entry.id, entry.lines.data.map((item) => item.id)])).toEqual([
    ["in_1", ["il_0"]],
    ["in_2", ["il_1", "il_2", "il_3"]],
  ]);
  const first = new URL(sent[0]?.url ?? "");
  expect(first.searchParams.get("subscription")).toBe("sub_1");
  expect(first.searchParams.get("created[gte]")).toBe("1700000000");
  expect(new URL(sent[1]?.url ?? "").searchParams.get("starting_after")).toBe("in_1");
  expect((await client.listPaidInvoices("sub_1")).map((entry) => entry.id)).toEqual(["in_1", "in_2"]);
});

test("credit notes are listed by invoice and created with their lines and the idempotency key", async () => {
  const note = {
    id: "cn_1",
    status: "issued" as const,
    amount: 1400,
    lines: { data: [{ invoice_line_item: "il_1", amount: 1400 }] },
    metadata: { marquekey_usage_period: "upd_1" },
  };
  const { outbound, sent } = recordingOutbound((request) =>
    request.method === "GET" ? json(200, { data: [note], has_more: false }) : json(200, note),
  );
  const client = httpStripe(outbound).client({ secretKey: "rk_test_abc" });
  expect(await client.listCreditNotes("in_1")).toEqual([note]);
  expect(new URL(sent[0]?.url ?? "").searchParams.get("invoice")).toBe("in_1");
  const created = await client.createCreditNote(
    { invoice: "in_1", lines: [{ type: "invoice_line_item", invoice_line_item: "il_1", amount: 1400 }] },
    "upd_1:adjustment_credit:in_1",
  );
  expect(created.id).toBe("cn_1");
  expect(sent[1]?.url).toEndWith("/v1/credit_notes");
  expect(sent[1]?.headers["idempotency-key"]).toBe("upd_1:adjustment_credit:in_1");
  expect(decodeURIComponent(sent[1]?.body ?? "").split("&")).toEqual([
    "invoice=in_1",
    "lines[0][type]=invoice_line_item",
    "lines[0][invoice_line_item]=il_1",
    "lines[0][amount]=1400",
  ]);
});

test("the server talks to api.stripe.com and connect.stripe.com", () => {
  expect(STRIPE_BASES).toEqual({ api: "https://api.stripe.com", connect: "https://connect.stripe.com" });
  expect(PLATFORM_STRIPE_API).toBe(STRIPE_BASES.api);
});
