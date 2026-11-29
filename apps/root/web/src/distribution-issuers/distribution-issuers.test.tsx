import assert from "node:assert/strict";
import { test } from "node:test";
import { render } from "../infra/testing.tsx";

const { Page } = await import("./distribution-issuers.page.tsx");

const BASE = { rootKid: "rk_1", productId: "prod_1", certificate: "cert", exp: "2029-01-01T00:00:00Z" };
const ISSUERS = [
  { ...BASE, kid: "dis_revoked", mode: "live", isActive: false, isRevoked: true },
  { ...BASE, kid: "dis_active", mode: "test", isActive: true, isRevoked: false },
  { ...BASE, kid: "dis_replaced", mode: "live", isActive: false, isRevoked: false },
];

function page(issuers: unknown[] | undefined) {
  return render(Page, {
    seed: (client) => {
      if (issuers) {
        client.setQueryData(["distribution-issuers"], issuers);
      }
      client.setQueryData(["root-keys"], []);
    },
  });
}

test("the issuers are a table with their status and translated mode, and only the active one offers its certificate", () => {
  const html = page(ISSUERS);
  assert.match(html, /<table/);
  assert.match(html, /Revoked/);
  assert.match(html, /Replaced/);
  assert.match(html, /Active/);
  assert.doesNotMatch(html, /\((live|test)\)/);
  assert.match(html, /Copy the certificate of dis_active/);
  assert.doesNotMatch(html, /Copy the certificate of dis_(revoked|replaced)/);
});

test("with no issuers the list says so", () => {
  assert.match(page([]), /No distribution issuers yet/);
});

test("the life and grace of the certificate carry the range of their settings", () => {
  const html = page([]);
  assert.match(html, /min="365" max="3650"/);
  assert.match(html, /min="0" max="90"/);
});
