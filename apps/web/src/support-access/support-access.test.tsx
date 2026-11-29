import assert from "node:assert/strict";
import { test } from "node:test";
import { infinite, render, seedDeferredMe, seedMe } from "../infra/testing.tsx";

const { Page } = await import("./support-access.page.tsx");
const { supportGrantsQuery } = await import("./support-access.queries.ts");

const BASE = {
  operatorEmail: "ops@example.test",
  reason: "Customer reported failing activations",
  durationHours: 4,
  requestedAt: "2026-10-02T10:00:00Z",
  approvedAt: null,
  expiresAt: "2026-10-02T14:00:00Z",
  revokedAt: null,
};

test("a pending request shows its reason and the owner can approve or reject it", () => {
  const html = render(Page, {
    seed: (client) => {
      seedMe(client);
      client.setQueryData(supportGrantsQuery.queryKey, infinite([{ ...BASE, id: "sag_1", state: "pending" }]));
    },
  });
  assert.match(html, /Customer reported failing activations/);
  assert.match(html, /ops@example\.test/);
  assert.match(html, /Approve/);
  assert.match(html, /Reject/);
});

test("an approved access can be revoked and shows when it ends", () => {
  const html = render(Page, {
    seed: (client) => {
      seedMe(client);
      client.setQueryData(
        supportGrantsQuery.queryKey,
        infinite([{ ...BASE, id: "sag_2", state: "active", approvedAt: "2026-10-02T10:05:00Z" }]),
      );
    },
  });
  assert.match(html, /Runs until/);
  assert.match(html, /Revoke/);
  assert.doesNotMatch(html, />Approve</);
});

test("with no requests the page says the operator has not asked", () => {
  const html = render(Page, {
    seed: (client) => {
      seedMe(client);
      client.setQueryData(supportGrantsQuery.queryKey, infinite([]));
    },
  });
  assert.match(html, /The operator has not asked for access/);
});

test("a role without manage sees the requests but not approve, reject or revoke", () => {
  const html = render(Page, {
    seed: (client) => {
      seedMe(client, "viewer");
      client.setQueryData(supportGrantsQuery.queryKey, infinite([{ ...BASE, id: "sag_3", state: "pending" }]));
    },
  });
  assert.match(html, /Customer reported failing activations/);
  assert.doesNotMatch(html, />Approve</);
  assert.doesNotMatch(html, />Reject</);
});

test("without a second factor the owner cannot approve or revoke", () => {
  const html = render(Page, {
    seed: (client) => {
      seedDeferredMe(client);
      client.setQueryData(supportGrantsQuery.queryKey, infinite([{ ...BASE, id: "sag_1", state: "pending" }]));
    },
  });
  assert.doesNotMatch(html, /Approve/);
  assert.doesNotMatch(html, /Reject/);
});
