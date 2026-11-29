import assert from "node:assert/strict";
import { test } from "node:test";
import type { ReactNode } from "react";
import { render, seedVendorMe } from "../infra/testing.tsx";

const RUNNER = "bun:test";
const { mock } = (await import(RUNNER)) as {
  mock: { module(name: string, factory: () => Record<string, unknown>): void };
};

const targets: string[] = [];
const search: { next?: string } = {};

mock.module("@tanstack/react-router", () => ({
  Link: ({ children, to }: { children: ReactNode; to: string }) => <a href={to}>{children}</a>,
  Navigate: ({ to }: { to: string }) => {
    targets.push(to);
    return null;
  },
  useNavigate: () => () => Promise.resolve(),
  useParams: () => ({}),
  useSearch: () => search,
  useLocation: () => ({ pathname: "/security-setup" }),
}));

const { Page } = await import("./auth.security-setup.page.tsx");

const landing = (resellerId: string | null, next?: string) => {
  targets.length = 0;
  search.next = next;
  render(Page, { seed: (client) => seedVendorMe(client, { role: "admin", resellerId }) });
  return targets;
};

test("with its second factor set, a reseller member lands on its own home and never on the vendor home", () => {
  assert.deepEqual(landing("rsl_1"), ["/licenses"]);
  assert.deepEqual(landing("rsl_1", "/"), ["/licenses"]);
  assert.deepEqual(landing("rsl_1", "/customers"), ["/customers"]);
  assert.deepEqual(landing(null), ["/"]);
});
