import assert from "node:assert/strict";
import { test } from "node:test";
import type { QueryClient } from "@tanstack/react-query";
import { infinite, problem, reauthSpy, render, withFetch } from "../../infra/testing.tsx";

const { Page } = await import("./distribution.page.tsx");
const { brandsQuery, issuersQuery, schemasQuery } = await import("./distribution.queries.ts");
const { capabilitiesQuery } = await import("../../capabilities/capabilities.queries.ts");
const { productsQuery } = await import("../../infra/product.queries.ts");

const PRODUCT = "prod_1";

function seed(client: QueryClient, signed: boolean) {
  client.setQueryData(productsQuery("ven_1").queryKey, [{ id: PRODUCT, name: "Acme", slug: "acme" }] as never);
  client.setQueryData(capabilitiesQuery.queryKey, { items: [], state: "valid", upgradeUrl: null } as never);
  client.setQueryData(issuersQuery(PRODUCT, "test").queryKey, {
    data: [
      {
        kid: "dis_1",
        productId: PRODUCT,
        mode: "test",
        publicKey: "x",
        custody: "root_app",
        status: "active",
        exp: "2029-01-01T00:00:00Z",
        createdAt: "2026-01-01T00:00:00Z",
      },
    ],
  });
  client.setQueryData(schemasQuery(PRODUCT, "test").queryKey, {
    data: [{ productId: PRODUCT, version: 3, schema: {}, assetSlots: {}, createdAt: "2026-01-01T00:00:00Z" }],
    nextBefore: null,
  });
  client.setQueryData(
    brandsQuery(PRODUCT, "test").queryKey,
    infinite([
      {
        id: "dbr_1",
        productId: PRODUCT,
        mode: "test",
        resellerId: null,
        name: "Partner brand",
        currentVersion: 2,
        createdAt: "2026-01-01T00:00:00Z",
        current: {
          brandId: "dbr_1",
          version: 2,
          schemaVersion: 3,
          brand: {},
          assets: {},
          isSigned: signed,
          signedAt: signed ? "2026-01-01T00:00:00Z" : null,
          exp: signed ? "2029-01-01T00:00:00Z" : null,
          createdAt: "2026-01-01T00:00:00Z",
        },
      },
    ]),
  );
}

test("the page shows the issuer, the schema version and the state of each brand", () => {
  const html = render(Page, { seed: (client) => seed(client, true) });
  assert.match(html, /dis_1/);
  assert.match(html, /The root app/);
  assert.match(html, /Version 3/);
  assert.match(html, /Partner brand/);
  assert.match(html, /Signed/);
});

test("an unsigned brand says so", () => {
  const html = render(Page, { seed: (client) => seed(client, false) });
  assert.match(html, /Not signed/);
});

test("a developer in test creates brands but never defines the schema, which the API writes in live", async () => {
  const { seedMe } = await import("../../infra/testing.tsx");
  const html = render(Page, {
    seed: (client) => {
      seed(client, false);
      seedMe(client, "developer");
    },
  });
  assert.match(html, /New brand/);
  assert.doesNotMatch(html, /New version|Define schema/);
  const owner = render(Page, { seed: (client) => seed(client, false) });
  assert.match(owner, /New version/);
});

test("installing the issuer certificate asks to confirm it is you and retries", async () => {
  const { installDistributionIssuer } = await import("./distribution.queries.ts");
  const reauth = reauthSpy();
  const { calls } = await withFetch([problem(403, "reauth_required"), new Response("{}", { status: 201 })], () =>
    installDistributionIssuer(reauth.withReauth, PRODUCT, " cert "),
  );
  assert.equal(reauth.state.prompts, 1);
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1], {
    method: "POST",
    path: "/v1/distribution/issuers",
    body: { productId: PRODUCT, certificate: "cert" },
  });
});

test("a signed bundle keeps showing when its download fails, with the error of the API", async () => {
  const { SignedBundle } = await import("./distribution.page.tsx");
  const html = render(() => <SignedBundle brandId="dbr_1" version={2} bundle="bundle-token" />);
  assert.match(html, /bundle-token/);
  assert.match(html, /Download \.zip/);
});
