import assert from "node:assert/strict";
import { test } from "node:test";
import type { QueryClient } from "@tanstack/react-query";
import { ACCOUNT } from "../../infra/fixtures.ts";
import { render } from "../../infra/testing.tsx";
import type { PortalReseller } from "../../infra/types.ts";

const { Page } = await import("./resellers.page.tsx");
const { portalResellersQuery, meQuery } = await import("../../infra/queries.ts");

const SERVER: PortalReseller = {
  id: "rsl_1",
  name: "Partner Co",
  topology: "server",
  status: "pending_certificate",
  product: { id: "prod_1", slug: "acme", name: "Acme Server" },
  planName: "Partner",
  certificate: null,
  subscription: { status: "active", currentPeriodEnd: "2026-12-01T00:00:00.000Z", cancelAtPeriodEnd: false },
  cutoffAt: null,
  canUploadRequest: true,
  canManageBilling: true,
};

function seed(resellers: PortalReseller[]) {
  return (client: QueryClient) => {
    client.setQueryData(meQuery.queryKey, ACCOUNT);
    client.setQueryData(portalResellersQuery.queryKey, { data: resellers });
  };
}

test("a server reseller waits for its certificate request and offers billing", () => {
  const html = render(Page, { seed: seed([SERVER]) });
  assert.match(html, /Waiting for your certificate request/);
  assert.match(html, /Upload request/);
  assert.match(html, /Manage billing/);
  assert.match(html, /Not issued yet/);
});

test("the cutoff of a server reseller shows before it cancels", () => {
  const html = render(Page, {
    seed: seed([
      {
        ...SERVER,
        status: "active",
        canUploadRequest: false,
        certificate: { kid: "rsli_1", status: "active", exp: "2027-11-01T00:00:00.000Z" },
        cutoffAt: "2027-12-01T00:00:00.000Z",
      },
    ]),
  });
  assert.match(html, /keep working until/);
  assert.doesNotMatch(html, /Upload request/);
});

test("a buyer without a reseller plan sees the empty state", () => {
  assert.match(render(Page, { seed: seed([]) }), /You do not resell any product/);
});

test("after the request goes up in chain mode the card waits for the signature instead of asking again", () => {
  const html = render(Page, {
    seed: seed([{ ...SERVER, certificate: { kid: "rsli_1", status: "pending", exp: null } }]),
  });
  assert.match(html, /Request received, waiting for signature/);
  assert.match(html, /Waiting for the signature of the provider/);
  assert.doesNotMatch(html, /Upload request/);
  assert.doesNotMatch(html, /Waiting for your certificate request/);
});

test("with the portal turned off the resale page shows the page of the brand", async () => {
  const { ApiError } = await import("@marquekey/ui/api-error.ts");
  const html = render(Page, {
    seed: (client) => {
      client.setQueryData(meQuery.queryKey, ACCOUNT);
      client
        .getQueryCache()
        .build(client, { queryKey: portalResellersQuery.queryKey })
        .setState({ status: "error", error: new ApiError(403, { code: "portal_disabled" }), fetchStatus: "idle" });
    },
  });
  assert.match(html, /The portal is closed right now/);
  assert.doesNotMatch(html, /You do not resell any product/);
});
