import assert from "node:assert/strict";
import { test } from "node:test";
import { render, seedMe } from "../infra/testing.tsx";
import type { IssuerKey, Product, Trust } from "../products/products.queries.ts";

const { Page } = await import("./trust.page.tsx");
const { RotateIssuerDialog } = await import("./trust.issuers.tsx");
const { productStore } = await import("../infra/product.ts");
const { issuersQuery, productQuery, trustQuery } = await import("../products/products.queries.ts");
const { capabilitiesQuery } = await import("../capabilities/capabilities.queries.ts");
const { modeStore } = await import("../infra/mode.ts");

const PRODUCT = { id: "prod_1", slug: "acme-server", name: "Acme Server" } as Product;

const ROOT: NonNullable<Trust["root"]> = {
  id: "root_1",
  publicKey: "mk_pub_test_key",
  status: "active",
  custody: "server",
  backupDownloadedAt: null,
  createdAt: "2026-10-01T00:00:00Z",
};

const ISSUER: IssuerKey = {
  kid: "iss_1",
  productId: "prod_1",
  publicKey: "x",
  status: "active",
  createdAt: "2026-10-01T00:00:00Z",
  revokedAt: null,
  current: {
    id: "icrt_1",
    rootId: "root_1",
    nbf: "2026-10-01T00:00:00Z",
    exp: "2027-10-01T00:00:00Z",
    certificate: "a.b.c",
  },
  next: null,
};

function renderTrust(trust: Trust) {
  productStore.set("ven_1", "prod_1");
  return render(Page, {
    seed: (client) => {
      seedMe(client);
      client.setQueryData(productQuery("prod_1").queryKey, PRODUCT);
      client.setQueryData(trustQuery("prod_1", "test").queryKey, trust);
      client.setQueryData(issuersQuery("prod_1", "test").queryKey, { data: [ISSUER], nextCursor: null });
    },
  });
}

const SIMPLE: Trust = {
  productId: "prod_1",
  mode: "test",
  trustMode: "simple",
  root: ROOT,
  activeKid: "iss_1",
  revocationSeq: null,
};

test("in simple mode the root lives on the server and offers the backup and the move to the root app", () => {
  const html = renderTrust(SIMPLE);
  assert.match(html, /aria-current="true"[^>]*>.*On this server/s);
  assert.match(html, /mk_pub_test_key/);
  assert.match(html, /Download backup/);
  assert.match(html, /Move to the root app/);
  assert.match(html, /Rotate issuer/);
  assert.match(html, /iss_1/);
  assert.doesNotMatch(html, /Upload the revocation list/);
});

test("the root actions share one bordered button style so they line up when they wrap", () => {
  const html = renderTrust(SIMPLE);
  for (const label of ["Download backup", "Restore from a backup", "Mark as compromised"]) {
    const button = html.match(new RegExp(`<button[^>]*class="([^"]*)"[^>]*>${label}</button>`))?.[1] ?? "";
    assert.match(button, /\bborder bg-card\b/, label);
  }
});

function renderRotate(isChain: boolean) {
  return render(() => (
    <RotateIssuerDialog
      open
      onClose={() => undefined}
      slug="acme-server"
      isChain={isChain}
      isPending={false}
      error={null}
      onConfirm={() => undefined}
    />
  ));
}

test("rotating the issuer asks for a confirmation that says what happens in each trust mode", () => {
  const page = renderTrust(SIMPLE);
  assert.doesNotMatch(page, /Rotate the issuer of acme-server/);
  const simple = renderRotate(false);
  assert.match(simple, /Rotate the issuer of acme-server/);
  assert.match(simple, /certifies it with the root/);
  assert.match(simple, /Cancel/);
  assert.match(simple, />Rotate the issuer</);
  const chain = renderRotate(true);
  assert.match(chain, /request to sign in the root app/);
  assert.doesNotMatch(chain, /certifies it with the root/);
});

test("in chain mode the root app holds the root and the page takes certificates and revocation lists", () => {
  const html = renderTrust({ ...SIMPLE, trustMode: "chain", root: { ...ROOT, custody: "root_app" } });
  assert.match(html, /Chain of trust/);
  assert.doesNotMatch(html, /Download backup/);
  assert.match(html, /Install certificate/);
  assert.match(html, /Upload the revocation list/);
});

test("a mode without a root offers to create it", () => {
  const html = renderTrust({ ...SIMPLE, root: null, activeKid: null });
  assert.match(html, /Create the test root/);
});

test("without a product the page asks to choose one", () => {
  productStore.set("ven_1", null);
  const html = render(Page, { seed: seedMe });
  assert.match(html, /Choose a product/);
});

function renderEnvironment(options: { archivedAt?: string; locked?: boolean; root?: Trust["root"] } = {}) {
  productStore.set("ven_1", "prod_1");
  modeStore.set("e_staging");
  const trust: Trust = { ...SIMPLE, mode: "e_staging", root: options.root === undefined ? ROOT : options.root };
  const html = render(Page, {
    seed: (client) => {
      seedMe(client);
      client.setQueryData(["environments", "ven_1"], {
        data: [
          {
            slug: "staging",
            mode: "e_staging",
            productId: "prod_1",
            name: "Staging",
            color: "#7c3aed",
            publicKey: ROOT.publicKey,
            archivedAt: options.archivedAt ?? null,
            createdAt: "2026-10-01T00:00:00Z",
          },
        ],
      });
      client.setQueryData(productQuery("prod_1").queryKey, PRODUCT);
      client.setQueryData(trustQuery("prod_1", "e_staging").queryKey, trust);
      client.setQueryData(issuersQuery("prod_1", "e_staging").queryKey, { data: [ISSUER], nextCursor: null });
      if (options.locked) {
        client.setQueryData(capabilitiesQuery.queryKey, {
          state: "unlicensed",
          upgradeUrl: null,
          items: [{ capability: "products.environments", status: "locked" }],
        } as never);
      }
    },
  });
  modeStore.set("test");
  return html;
}

test("in an environment the page manages its root and issuers and never offers the root app", () => {
  const html = renderEnvironment();
  assert.match(html, /Staging/);
  assert.match(html, /mk_pub_test_key/);
  assert.match(html, /iss_1/);
  assert.match(html, /Rotate issuer/);
  assert.match(html, /Revoke/);
  assert.match(html, /Download backup/);
  assert.match(html, /Restore from a backup/);
  assert.match(html, /Mark as compromised/);
  assert.doesNotMatch(html, /Move to the root app/);
  assert.doesNotMatch(html, /In the root app/);
});

test("an environment without a root offers its own root", () => {
  const html = renderEnvironment({ root: null });
  assert.match(html, /Create the environment root/);
  assert.doesNotMatch(html, /Create the test root/);
});

test("an archived environment keeps its root and issuers in view and offers only the backup", () => {
  const html = renderEnvironment({ archivedAt: "2026-10-20T00:00:00Z" });
  assert.match(html, /Archived/);
  assert.match(html, /This environment is archived/);
  assert.match(html, /iss_1/);
  assert.match(html, /Download backup/);
  assert.doesNotMatch(html, /Rotate issuer/);
  assert.doesNotMatch(html, /Renew/);
  assert.doesNotMatch(html, />Revoke</);
  assert.doesNotMatch(html, /Restore from a backup/);
  assert.doesNotMatch(html, /Mark as compromised/);
});

test("without the license an environment is read only", () => {
  const html = renderEnvironment({ locked: true });
  assert.match(html, /is read only/);
  assert.doesNotMatch(html, /Rotate issuer/);
  assert.doesNotMatch(html, /Mark as compromised/);
});
