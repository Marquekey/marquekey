import assert from "node:assert/strict";
import { test } from "node:test";
import type { QueryClient } from "@tanstack/react-query";
import { RULES, render, seedMe, seedRules } from "../infra/testing.tsx";

const { Page } = await import("./users.security.page.tsx");
const { authPolicyQuery } = await import("./users.queries.ts");

function seed(client: QueryClient, role: "owner" | "admin") {
  seedMe(client, role);
  seedRules(client, [
    ...RULES,
    {
      operationId: "authPolicy.update",
      access: "write",
      writes: "live",
      permission: "vendor:manage",
      resellerPermission: null,
      reseller: "no",
    },
  ]);
  client.setQueryData(authPolicyQuery.queryKey, {
    sessionMaxAgeHours: 8,
    sessionIdleMinutes: null,
    ssoRequired: false,
    instance: { sessionMaxAgeHours: 720, sessionIdleMinutes: 60 },
  });
}

test("the owner edits the session limits", () => {
  const html = render(Page, { seed: (client) => seed(client, "owner") });
  assert.match(html, /Save limits/);
  assert.match(html, /<input/);
});

test("an admin reads the session limits without controls to change them", () => {
  const html = render(Page, { seed: (client) => seed(client, "admin") });
  assert.doesNotMatch(html, /Save limits/);
  assert.doesNotMatch(html, /<input/);
  assert.match(html, /8 hours/);
  assert.match(html, /60 minutes/);
  assert.match(html, /Only the owner changes the sign-in policy/);
});
