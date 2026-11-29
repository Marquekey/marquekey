import assert from "node:assert/strict";
import { test } from "node:test";
import { render } from "../infra/testing.tsx";
import type { PaymentLinkView } from "../infra/types.ts";

const { Page } = await import("./pay.page.tsx");

const TOKEN = "mk_pay_token";

const VIEW: PaymentLinkView = {
  status: "open",
  product: { name: "Acme Server", slug: "acme" },
  customerName: "Globex",
  recipient: "a***@globex.test",
  isSignedIn: false,
  isRecipient: null,
  expiresAt: "2026-02-01T00:00:00.000Z",
  quote: {
    planName: "Business",
    term: "fixed",
    interval: "P1Y",
    amount: 120000,
    currency: "usd",
    maxActivations: 3,
    description: "Annual agreement",
    isRenewal: false,
  },
};

function show(view: PaymentLinkView) {
  return render(Page, {
    params: { token: TOKEN },
    seed: (client) => client.setQueryData(["payment-link", TOKEN], view),
  });
}

test("the quote shows the amount, the plan and asks the recipient to sign in", () => {
  const html = show(VIEW);
  assert.match(html, /\$1,200\.00/);
  assert.match(html, /Business/);
  assert.match(html, /Annual agreement/);
  assert.match(html, /a\*\*\*@globex\.test/);
  assert.match(html, /Sign in to pay/);
  assert.doesNotMatch(html, /marquekey/i);
});

test("the recipient sees Pay, another contact is told to switch and a paid link says so", () => {
  assert.match(show({ ...VIEW, isSignedIn: true, isRecipient: true }), /Pay \$1,200\.00/);
  const other = show({ ...VIEW, isSignedIn: true, isRecipient: false });
  assert.match(other, /Sign in with another address/);
  assert.doesNotMatch(other, /Pay \$1,200/);
  assert.match(show({ ...VIEW, status: "paid" }), /Already paid/);
});
