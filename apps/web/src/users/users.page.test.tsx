import assert from "node:assert/strict";
import { test } from "node:test";
import type { QueryClient } from "@tanstack/react-query";
import { infinite, problem, reauthSpy, render, seedMe, withFetch } from "../infra/testing.tsx";

const { Page } = await import("./users.page.tsx");
const { usersQuery } = await import("./users.queries.ts");
const { invitationsQuery, inviteUser } = await import("../invitations/invitations.queries.ts");
const { capabilitiesQuery } = await import("../capabilities/capabilities.queries.ts");

const PEOPLE = [
  {
    id: "mem_1",
    userId: "usr_4",
    email: "peer@example.test",
    name: "Peer",
    role: "admin",
    twoFactorEnabled: true,
    hasPasskey: false,
    isInstanceOperator: false,
  },
  {
    id: "mem_2",
    userId: "usr_2",
    email: "boss@example.test",
    name: "Boss",
    role: "owner",
    twoFactorEnabled: true,
    hasPasskey: false,
    isInstanceOperator: false,
  },
  {
    id: "mem_3",
    userId: "usr_3",
    email: "key@example.test",
    name: "Keyholder",
    role: "viewer",
    twoFactorEnabled: false,
    hasPasskey: true,
    isInstanceOperator: false,
  },
];

function seed(role: "owner" | "admin", isLocked = false) {
  return (client: QueryClient) => {
    seedMe(client, role);
    client.setQueryData(usersQuery.queryKey, infinite(PEOPLE) as never);
    client.setQueryData(invitationsQuery.queryKey, infinite([]) as never);
    client.setQueryData(capabilitiesQuery.queryKey, {
      state: "valid",
      upgradeUrl: null,
      items: [
        {
          capability: "auth.productRoles",
          status: isLocked ? "locked" : "enabled",
          tier: "enterprise",
          scope: "vendor",
          limitKey: null,
          limit: null,
        },
      ],
    } as never);
  };
}

test("an admin sees the role of an owner as text with no Remove, and an owner gets both", () => {
  const admin = render(Page, { seed: seed("admin") });
  assert.doesNotMatch(admin, /aria-label="Role of Boss"/);
  assert.match(admin, /aria-label="Role of Keyholder"/);
  assert.match(admin, /Remove/);
  const removeCount = (html: string) => html.match(/>Remove</g)?.length ?? 0;
  assert.equal(removeCount(admin), 2);
  const owner = render(Page, { seed: seed("owner") });
  assert.match(owner, /aria-label="Role of Keyholder"/);
  assert.equal(removeCount(owner), 3);
});

test("No access is offered only when auth.productRoles is not locked", () => {
  assert.doesNotMatch(render(Page, { seed: seed("owner", true) }), /No access/);
  assert.match(render(Page, { seed: seed("owner", false) }), /No access/);
});

test("a person with only a passkey does not read as Not set up", () => {
  const html = render(Page, { seed: seed("admin") });
  assert.match(html, /Passkey/);
  assert.equal(html.match(/Not set up/g)?.length ?? 0, 0);
});

test("inviting asks to confirm identity and retries when the session is old", async () => {
  const reauth = reauthSpy();
  const { calls } = await withFetch([problem(403, "reauth_required"), new Response(null, { status: 204 })], () =>
    inviteUser(reauth.withReauth, { email: "new@example.test", role: "owner" }),
  );
  assert.equal(reauth.state.prompts, 1);
  assert.deepEqual(
    calls.map((call) => `${call.method} ${call.path}`),
    ["POST /v1/invitations", "POST /v1/invitations"],
  );
});
