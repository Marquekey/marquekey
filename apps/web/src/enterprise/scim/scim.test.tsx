import assert from "node:assert/strict";
import { test } from "node:test";
import type { QueryClient } from "@tanstack/react-query";
import type { CapabilityState } from "../../capabilities/capabilities.queries.ts";
import { infinite, render } from "../../infra/testing.tsx";

const { Page } = await import("./scim.page.tsx");
const { scimGroupsQuery, SCIM_KEY } = await import("./scim.queries.ts");
const { capabilitiesQuery } = await import("../../capabilities/capabilities.queries.ts");

const GROUP = {
  id: "scimg_1",
  displayName: "Engineering",
  externalId: null,
  connection: { id: "sso_1", name: "Entra" },
  memberCount: 3,
  mappings: [
    {
      id: "scimm_1",
      scimGroupId: "scimg_1",
      role: "developer",
      customRoleId: null,
      customRoleName: null,
      productIds: null,
      createdAt: "2026-10-01T00:00:00Z",
    },
  ],
  createdAt: "2026-10-01T00:00:00Z",
};

function seed(client: QueryClient, status: CapabilityState["status"]) {
  client.setQueryData(capabilitiesQuery.queryKey, {
    state: status === "locked" ? "unlicensed" : "valid",
    upgradeUrl: null,
    items: [
      { capability: "auth.sso", tier: "enterprise", scope: "vendor", status, limitKey: "sso.users", limit: null },
    ],
  } as never);
  client.setQueryData(scimGroupsQuery.queryKey, infinite([GROUP]) as never);
  client.setQueryData([...SCIM_KEY, "tokens"], {
    baseUrl: "https://marquekey.example.com/scim/v2",
    items: [
      {
        id: "scim_1",
        prefix: "mk_scim_AbCd",
        connection: { id: "sso_1", name: "Entra" },
        createdBy: { id: "usr_1", email: "owner@example.com" },
        status: "active",
        createdAt: "2026-10-01T00:00:00Z",
        lastUsedAt: null,
        expiresAt: null,
        revokedAt: null,
      },
    ],
  });
}

test("groups show their members and what they are mapped to, and the page offers a new token", () => {
  const html = render(Page, { seed: (client) => seed(client, "enabled") });
  assert.match(html, /Engineering/);
  assert.match(html, /3 members/);
  assert.match(html, /Developer on the whole vendor/);
  assert.match(html, /New token/);
  assert.match(html, /mk_scim_AbCd/);
});

test("without the license everything stays visible and nothing new can be created", () => {
  const html = render(Page, { seed: (client) => seed(client, "locked") });
  assert.match(html, /Engineering/);
  assert.doesNotMatch(html, /New token/);
});
