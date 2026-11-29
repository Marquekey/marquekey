import assert from "node:assert/strict";
import { test } from "node:test";
import { render, seedDeferredMe, seedMe } from "../infra/testing.tsx";

const { Page } = await import("./vendor-deletion.page.tsx");
const { deletionQuery } = await import("./vendor-deletion.queries.ts");

const READY: import("./vendor-deletion.queries.ts").VendorDeletion = {
  slug: "example-inc",
  status: "active",
  deletionRequestedAt: null,
  purgeAt: null,
  subscription: { status: "active", cancelAtPeriodEnd: false, currentPeriodEnd: "2026-12-01T00:00:00Z" },
  customerSubscriptions: [{ connectionId: "stc_1", accountId: "acct_123", connectionStatus: "active", renewing: 2 }],
  activeInstances: 5,
  movedInstances: 0,
  rootsWithoutBackup: [{ productId: "prod_1", productName: "Acme Server" }],
};

test("before deleting the owner sees what still renews, the roots without backup and must type the slug", () => {
  const html = render(Page, {
    seed: (client) => {
      seedMe(client);
      client.setQueryData(deletionQuery.queryKey, READY);
    },
  });
  assert.match(html, /Your plan still renews/);
  assert.match(html, /acct_123/);
  assert.match(html, /Acme Server/);
  assert.match(html, /Type example-inc to confirm/);
  assert.doesNotMatch(html, /Keep this vendor/);
});

test("a vendor being deleted shows when everything goes and how to keep it", () => {
  const html = render(Page, {
    seed: (client) => {
      seedMe(client);
      client.setQueryData(deletionQuery.queryKey, {
        ...READY,
        status: "deleting",
        deletionRequestedAt: "2026-11-01T00:00:00Z",
        purgeAt: "2026-12-01T00:00:00Z",
      });
    },
  });
  assert.match(html, /This vendor is being deleted/);
  assert.match(html, /Keep this vendor/);
  assert.doesNotMatch(html, /Delete vendor<\/button>/);
});

const CLEAR = {
  ...READY,
  subscription: { status: "active", cancelAtPeriodEnd: true, currentPeriodEnd: "2026-12-01T00:00:00Z" },
  customerSubscriptions: [],
};

function deleteButtonOf(html: string) {
  return /<button[^>]*>(?:(?!<\/button>).)*Delete vendor<\/button>/s.exec(html)?.[0] ?? "";
}

test("the delete button stays disabled while the plan or a customer subscription renews, even with the slug typed", () => {
  for (const deletion of [
    READY,
    { ...READY, customerSubscriptions: [] },
    { ...CLEAR, customerSubscriptions: READY.customerSubscriptions },
  ]) {
    const html = render(Page, {
      seed: (client) => {
        seedMe(client);
        client.setQueryData(deletionQuery.queryKey, deletion);
      },
    });
    assert.match(deleteButtonOf(html), /disabled/);
    assert.match(deleteButtonOf(html), /aria-describedby/);
  }
});

test("a vendor that is moving cannot be deleted", () => {
  const html = render(Page, {
    seed: (client) => {
      seedMe(client);
      client.setQueryData(deletionQuery.queryKey, { ...CLEAR, status: "moving" });
    },
  });
  assert.match(deleteButtonOf(html), /disabled/);
  assert.match(html, /Finish or cancel the move/);
});

test("without a second factor every write of the page is inside a disabled fieldset", () => {
  const html = render(Page, {
    seed: (client) => {
      seedDeferredMe(client);
      client.setQueryData(deletionQuery.queryKey, CLEAR);
    },
  });
  assert.match(html, /<fieldset disabled/);
  const withFactor = render(Page, {
    seed: (client) => {
      seedMe(client);
      client.setQueryData(deletionQuery.queryKey, CLEAR);
    },
  });
  assert.match(withFactor, /<fieldset class="contents"/);
});
