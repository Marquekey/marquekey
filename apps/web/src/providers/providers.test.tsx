import assert from "node:assert/strict";
import { test } from "node:test";
import { infinite, render, seedMe } from "../infra/testing.tsx";

const { Page } = await import("./providers.page.tsx");
const { MappingsPanel } = await import("./providers.mappings.tsx");
const { providersQuery, mappingsQuery } = await import("./providers.queries.ts");
const { productsQuery } = await import("../infra/product.queries.ts");
const { capabilitiesQuery } = await import("../capabilities/capabilities.queries.ts");

const provider = {
  id: "ppv_1",
  mode: "test",
  kind: "paddle" as const,
  accountLabel: "Acme on Paddle",
  environment: "sandbox" as const,
  status: "revoked" as const,
  lastError: "key_rejected",
  hasWebhookEndpoint: true,
  connectedAt: "2026-10-01T00:00:00Z",
  lastSweptAt: null,
  deletedAt: null,
};

const mapping = {
  id: "ppm_1",
  providerId: "ppv_1",
  productId: "prod_1",
  externalRef: "pri_yearly",
  planId: "plan_1",
  instances: 3,
  addons: {},
  supportLevelKey: null,
  interval: "P1Y" as const,
  perpetual: false,
  checkoutUrl: null,
  enabled: true,
  createdAt: "2026-10-01T00:00:00Z",
  updatedAt: "2026-10-01T00:00:00Z",
};

test("each source shows its provider, environment and why it stopped working", () => {
  const html = render(Page, {
    seed: (client) => {
      seedMe(client);
      client.setQueryData(providersQuery("test").queryKey, infinite([provider]));
      client.setQueryData(mappingsQuery("test", "ppv_1").queryKey, infinite([mapping]));
      client.setQueryData(productsQuery("ven_1").queryKey, [{ id: "prod_1", name: "Acme Server" }]);
    },
  });
  assert.match(html, /Acme on Paddle/);
  assert.match(html, /Paddle/);
  assert.match(html, /Sandbox/);
  assert.match(html, /Access revoked/);
  assert.match(html, /key_rejected/);
  assert.match(html, /pri_yearly/);
  assert.match(html, /Acme Server/);
  assert.match(html, /Connect a source/);
  assert.doesNotMatch(html, /apikey/i);
});

test("without sources the page invites to connect one", () => {
  const html = render(Page, {
    seed: (client) => {
      seedMe(client);
      client.setQueryData(providersQuery("test").queryKey, infinite([]));
    },
  });
  assert.match(html, /No payment source in this mode/);
});

test("a locked capability keeps the list and turns the connect button into an explanation", () => {
  const html = render(Page, {
    seed: (client) => {
      seedMe(client);
      client.setQueryData(providersQuery("test").queryKey, infinite([{ ...provider, status: "active" as const }]));
      client.setQueryData(capabilitiesQuery.queryKey, {
        state: "unlicensed",
        upgradeUrl: "https://example.com",
        items: [
          {
            capability: "store.providers",
            tier: "enterprise",
            scope: "vendor",
            status: "locked",
            limitKey: null,
            limit: null,
          },
        ],
      });
    },
  });
  assert.match(html, /Acme on Paddle/);
  assert.match(html, /needs a license with more payment providers/);
  assert.doesNotMatch(html, /Connect a source/);
});

test("a role that cannot manage connections only reads the list", () => {
  const html = render(Page, {
    seed: (client) => {
      seedMe(client, "admin");
      client.setQueryData(providersQuery("test").queryKey, infinite([{ ...provider, status: "active" as const }]));
    },
  });
  assert.match(html, /Acme on Paddle/);
  assert.doesNotMatch(html, /Connect a source/);
});

test("the mappings panel is read only when the role cannot edit", () => {
  const html = render(() => <MappingsPanel provider={{ ...provider, status: "active" }} canEdit={false} />, {
    seed: (client) => {
      seedMe(client);
      client.setQueryData(mappingsQuery("test", "ppv_1").queryKey, infinite([mapping]));
    },
  });
  assert.match(html, /pri_yearly/);
  assert.match(html, /Yearly/);
  assert.doesNotMatch(html, /Add mapping/);
});
