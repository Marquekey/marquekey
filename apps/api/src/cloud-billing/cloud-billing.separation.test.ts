import { expect, test } from "bun:test";
import { readdir, readFile } from "node:fs/promises";
import { fixtureId, seededRandom } from "@marquekey/db/testing/fixtures";
import { useHarness } from "../infra/testing.ts";

const SOURCE_ROOT = new URL("../", import.meta.url);
const PLATFORM_FEATURES = ["cloud-billing", "enterprise/cloud-billing"];
const CONNECT_FEATURES = ["stripe-connections", "stripe-events", "orders", "subscriptions", "payment-links", "store"];
const PLATFORM_MARKERS = [
  "@marquekey/db/cloud-billing",
  "platformBillingSettings",
  "platformStripeEvents",
  "vendorSubscriptions",
  "cloud-billing/",
  '"billing.',
];
const CONNECT_MARKERS = [
  "@marquekey/db/stripe",
  "infra/stripe.ts",
  "deps.stripe",
  "stripeConnections",
  "stripeEvents",
  "stripe-connections/",
  "stripe-events/",
  '"stripe.',
];

async function sourcesOf(features: readonly string[]) {
  const sources: { file: string; text: string }[] = [];
  for (const feature of features) {
    const folder = new URL(`${feature}/`, SOURCE_ROOT);
    const files = await readdir(folder, { recursive: true }).catch(() => []);
    for (const file of files.filter((name) => name.endsWith(".ts") && !name.endsWith(".test.ts"))) {
      sources.push({ file: `${feature}/${file}`, text: await readFile(new URL(file, folder), "utf8") });
    }
  }
  return sources;
}

function crossings(sources: { file: string; text: string }[], markers: readonly string[]) {
  return sources.flatMap(({ file, text }) =>
    markers.filter((marker) => text.includes(marker)).map((marker) => `${file}: ${marker}`),
  );
}

test("the Stripe of Marquekey never reads the tables, settings or services of Stripe Connect", async () => {
  const platform = await sourcesOf(PLATFORM_FEATURES);
  expect(platform.length).toBeGreaterThan(5);
  expect(crossings(platform, CONNECT_MARKERS)).toEqual([]);
});

test("Stripe Connect of the vendors never reads the tables, settings or services of the Stripe of Marquekey", async () => {
  const connect = await sourcesOf(CONNECT_FEATURES);
  expect(connect.length).toBeGreaterThan(5);
  expect(crossings(connect, PLATFORM_MARKERS)).toEqual([]);
});

const harness = useHarness("cloud_billing_selfhosted");
const random = seededRandom("cloud_billing_selfhosted");

test("outside cloud the billing routes and the webhook answer 404", async () => {
  const owner = {
    vendorId: fixtureId(random, "ven_"),
    mode: "test" as const,
    resellerId: null,
    role: "owner" as const,
  };
  for (const [method, path] of [
    ["GET", "/v1/cloud/billing"],
    ["POST", "/v1/cloud/billing/portal"],
    ["POST", "/v1/cloud/billing/cancel"],
  ] as const) {
    expect([path, (await harness.request(owner, method, path)).status]).toEqual([path, 404]);
  }
  const webhook = await harness.request(null, "POST", "/v1/cloud/stripe/webhook", {});
  expect(webhook.status).toBe(404);
  const operator = { ...owner, vendorId: fixtureId(random, "ven_"), isOperator: true };
  expect((await harness.request(operator, "GET", "/v1/cloud/operator/billing")).status).toBe(404);
});
