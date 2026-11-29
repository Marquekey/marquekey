import assert from "node:assert/strict";
import { test } from "node:test";
import { render } from "../../infra/testing.tsx";
import { publicKeySnippet, rotationOf } from "./rotation.model.ts";
import type { ProductRoot } from "./rotation.queries.ts";

const { Page } = await import("./rotation.page.tsx");
const { adoptionQuery, rootsQuery } = await import("./rotation.queries.ts");
const { capabilitiesQuery } = await import("../../capabilities/capabilities.queries.ts");
const { productsQuery } = await import("../../infra/product.queries.ts");

function root(overrides: Partial<ProductRoot>): ProductRoot {
  return {
    id: "root_1",
    publicKey: "mk_pub_test_old",
    status: "active",
    custody: "server",
    minVersion: null,
    isCurrent: true,
    promotedAt: null,
    certificatesUntil: null,
    createdAt: "2026-01-01T00:00:00Z",
    ...overrides,
  };
}

const NEWER = { id: "root_2", publicKey: "mk_pub_test_new", isCurrent: false, createdAt: "2026-02-01T00:00:00Z" };

test("the step follows the roots of the mode", () => {
  assert.equal(rotationOf([root({})]).step, "add");
  assert.equal(rotationOf([root({}), root(NEWER)]).step, "publish");
  const declared = rotationOf([root({}), root({ ...NEWER, minVersion: "2.0.0" })]);
  assert.equal(declared.step, "promote");
  assert.equal(declared.incoming?.id, "root_2");
  const promoted = rotationOf([
    root({ isCurrent: false }),
    root({ ...NEWER, isCurrent: true, minVersion: "2.0.0", promotedAt: "2026-03-01T00:00:00Z" }),
  ]);
  assert.equal(promoted.step, "retire");
  assert.equal(promoted.outgoing?.id, "root_1");
  assert.equal(promoted.incoming?.id, "root_2");
  assert.equal(rotationOf([root({ status: "retired", isCurrent: false }), root(NEWER)]).step, "add");
});

test("the snippet lists both keys in order", () => {
  assert.equal(publicKeySnippet(["a", "b"]), 'publicKey: ["a", "b"]');
});

test("a promoted root shows its adoption and warns of the brands to sign again", () => {
  const roots = [
    root({ isCurrent: false }),
    root({ ...NEWER, isCurrent: true, minVersion: "2.0.0", promotedAt: "2026-03-01T00:00:00Z" }),
  ];
  const html = render(Page, {
    seed: (client) => {
      client.setQueryData(productsQuery("ven_1").queryKey, [{ id: "prod_1", name: "Acme", slug: "acme" }] as never);
      client.setQueryData(capabilitiesQuery.queryKey, { items: [], state: "valid", upgradeUrl: null } as never);
      client.setQueryData(rootsQuery("prod_1", "test").queryKey, {
        trustMode: "simple",
        isImported: false,
        data: roots,
        publicKeys: [roots[0]?.publicKey ?? "", roots[1]?.publicKey ?? ""],
        issuers: [],
        brandsToResign: 2,
      });
      client.setQueryData(adoptionQuery("prod_1", "test").queryKey, {
        targetPercent: 95,
        windowDays: 30,
        roots: [
          {
            rootId: "root_2",
            minVersion: "2.0.0",
            total: 10,
            adopted: 8,
            left: 2,
            withoutVersion: 1,
            percent: 80,
            isReached: false,
          },
        ],
      });
    },
  });
  assert.match(html, /Retire the old root/);
  assert.match(html, /8 of 10 activations/);
  assert.match(html, /2 signed brands/);
  assert.match(html, /report no version/);
  assert.match(html, /Current/);
});

test("in chain mode a promotion forces only below the adoption goal, with the same warning", async () => {
  const { chainPromoteBody, PromoteDialog } = await import("./rotation.dialogs.tsx");
  const issuers = [{ kid: "iss_1" }] as never;
  assert.equal(chainPromoteBody(issuers, { iss_1: " cert " }, { isReached: true } as never).force, false);
  assert.deepEqual(chainPromoteBody(issuers, { iss_1: " cert " }, undefined), {
    force: true,
    certificates: [{ kid: "iss_1", certificate: "cert" }],
  });
  const low = render(() => (
    <PromoteDialog
      productId="prod_1"
      root={root({ isCurrent: false, status: "pending" } as never)}
      issuers={issuers}
      adoption={undefined}
      onClose={() => undefined}
    />
  ));
  assert.match(low, /Adoption is below the goal/);
  assert.match(low, /Promote anyway/);
});

test("the roots table puts its headers in a row and has a name", () => {
  const html = render(Page, {
    seed: (client) => {
      client.setQueryData(productsQuery("ven_1").queryKey, [{ id: "prod_1", name: "Acme", slug: "acme" }] as never);
      client.setQueryData(capabilitiesQuery.queryKey, { items: [], state: "valid", upgradeUrl: null } as never);
      client.setQueryData(rootsQuery("prod_1", "test").queryKey, {
        trustMode: "simple",
        isImported: false,
        data: [root({})],
        publicKeys: ["mk_pub_test_old"],
        issuers: [],
        brandsToResign: 0,
      });
    },
  });
  assert.match(html, /<thead[^>]*><tr><th/);
  assert.match(html, /aria-label="Roots of this mode"/);
});
