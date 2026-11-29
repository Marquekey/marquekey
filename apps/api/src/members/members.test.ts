import { expect, test } from "bun:test";
import { apiKeys } from "@marquekey/db/api-keys";
import { events } from "@marquekey/db/events";
import { invitations } from "@marquekey/db/invitations";
import { passkeys } from "@marquekey/db/passkeys";
import { sessions } from "@marquekey/db/sessions";
import { fixtureId, seededRandom } from "@marquekey/db/testing/fixtures";
import { users } from "@marquekey/db/users";
import { newId } from "@marquekey/platform/ids";
import { addHours } from "@marquekey/platform/time";
import { and, eq, isNull } from "drizzle-orm";
import { runConcurrently, type TestPrincipal, useHarness } from "../infra/testing.ts";

const random = seededRandom("members");
const harness = useHarness("members");

function vendor() {
  const vendorId = fixtureId(random, "ven_");
  const as = (role: TestPrincipal["role"], extra: Partial<TestPrincipal> = {}): TestPrincipal => ({
    vendorId,
    mode: "test",
    resellerId: null,
    role,
    ...extra,
  });
  return { vendorId, as };
}

async function membershipOf(principal: TestPrincipal) {
  await harness.request(principal, "GET", "/v1/me");
  const listed = (await harness.request({ ...principal, role: "owner" }, "GET", "/v1/users")).json as {
    data: { id: string; role: string; userId: string }[];
  };
  const found = listed.data.find((item) => item.role === principal.role);
  if (!found) {
    throw new Error(`no ${principal.role} in the vendor`);
  }
  return found;
}

test("two owners demoting each other at the same time leave one owner: the second is rejected", async () => {
  const { as } = vendor();
  const first = await membershipOf(as("owner"));
  const promoted = await membershipOf(as("admin"));
  expect((await harness.request(as("owner"), "PATCH", `/v1/users/${promoted.id}`, { role: "owner" })).status).toBe(200);
  const second = as("owner", { userId: promoted.userId });
  const firstHeaders = await harness.credentialHeaders(as("owner"));
  const secondHeaders = await harness.credentialHeaders(second);
  const patch = async (headers: Record<string, string>, id: string): Promise<Response> =>
    await harness.app.request(`/v1/users/${id}`, {
      method: "PATCH",
      headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify({ role: "admin" }),
    });
  const results = await runConcurrently(2, (index) =>
    index === 0 ? patch(firstHeaders, promoted.id) : patch(secondHeaders, first.id),
  );
  const statuses = results.map((result) => (result.status === "fulfilled" ? result.value.status : 0)).sort();
  expect(statuses[0]).toBe(200);
  expect([403, 409]).toContain(statuses[1] ?? 0);
  const owners = (await harness.request(as("owner"), "GET", "/v1/users")).json as { data: { role: string }[] };
  expect(owners.data.filter((item) => item.role === "owner").length).toBeGreaterThanOrEqual(1);
});

test("an admin cannot give the owner role, change an owner or invite an owner", async () => {
  const { as } = vendor();
  const developer = await membershipOf(as("developer"));
  const owner = await membershipOf(as("owner"));
  expect((await harness.request(as("admin"), "PATCH", `/v1/users/${developer.id}`, { role: "owner" })).status).toBe(
    403,
  );
  expect((await harness.request(as("admin"), "DELETE", `/v1/users/${owner.id}`)).status).toBe(403);
  const invite = await harness.request(as("admin"), "POST", "/v1/invitations", { email: "a@b.test", role: "owner" });
  expect(invite.status).toBe(403);
  expect((await harness.request(as("admin"), "PATCH", `/v1/users/${developer.id}`, { role: "sales" })).status).toBe(
    200,
  );
});

test("changing the role of an owner needs a recent sign-in", async () => {
  const { as } = vendor();
  const developer = await membershipOf(as("developer"));
  const stale = { authenticatedAt: new Date(harness.clock.now().getTime() - 3_600_000) };
  const promote = await harness.request(as("owner", stale), "PATCH", `/v1/users/${developer.id}`, { role: "owner" });
  expect(promote.status).toBe(403);
  expect(promote.json).toMatchObject({ code: "reauth_required" });
  const plain = await harness.request(as("owner", stale), "PATCH", `/v1/users/${developer.id}`, { role: "viewer" });
  expect(plain.status).toBe(200);
});

test("removing a user revokes their web and CLI sessions, their pending invitations and their API keys", async () => {
  const { vendorId, as } = vendor();
  const admin = as("admin");
  await harness.request(admin, "GET", "/v1/me");
  await harness.request({ ...admin, credential: "cli" }, "GET", "/v1/api-keys");
  const invited = await harness.request(admin, "POST", "/v1/invitations", { email: "new@people.test", role: "viewer" });
  expect(invited.status).toBe(201);
  const created = await harness.request(admin, "POST", "/v1/api-keys", { name: "ci", scopes: ["events:read"] });
  const secret = (created.json as { secret: string }).secret;
  const target = await membershipOf(admin);
  expect((await harness.request(as("owner"), "DELETE", `/v1/users/${target.id}`)).status).toBe(200);
  expect(await harness.db.select().from(sessions).where(eq(sessions.userId, target.userId))).toEqual([]);
  const pending = await harness.db
    .select()
    .from(invitations)
    .where(and(eq(invitations.vendorId, vendorId), isNull(invitations.revokedAt)));
  expect(pending).toEqual([]);
  const keys = await harness.db.select().from(apiKeys).where(eq(apiKeys.vendorId, vendorId));
  expect(keys.map((key) => [key.createdBy, key.revokedAt !== null])).toEqual([[null, true]]);
  const sent = await harness.db.select().from(invitations).where(eq(invitations.vendorId, vendorId));
  expect(sent.map((invitation) => [invitation.invitedBy, invitation.revokedAt !== null])).toEqual([[null, true]]);
  const history = await harness.db.select({ action: events.action }).from(events).where(eq(events.vendorId, vendorId));
  expect(history.map(({ action }) => action)).toEqual(
    expect.arrayContaining(["api_key.created", "user.invited", "user.removed"]),
  );
  const probe = await harness.app.request("/v1/api-keys", { headers: { authorization: `Bearer ${secret}` } });
  expect(probe.status).toBe(401);
});

test("the only operator of the instance cannot be removed until the operator moves to another owner", async () => {
  const { as } = vendor();
  const operator = as("owner", { isOperator: true });
  await harness.request(operator, "GET", "/v1/me");
  const operatorMembership = await membershipOf(operator);
  const other = await membershipOf(as("admin"));
  await harness.db.update(users).set({ isInstanceOperator: false });
  await harness.db.update(users).set({ isInstanceOperator: true }).where(eq(users.id, operatorMembership.userId));
  expect((await harness.request(operator, "PATCH", `/v1/users/${other.id}`, { role: "owner" })).status).toBe(200);
  const removed = await harness.request(
    as("owner", { userId: other.userId }),
    "DELETE",
    `/v1/users/${operatorMembership.id}`,
  );
  expect(removed.status).toBe(409);
  expect(removed.json).toMatchObject({ code: "last_operator" });
  const moved = await harness.request(operator, "POST", "/v1/operator", { userId: other.userId });
  expect(moved.status).toBe(200);
  const [after] = await harness.db.select().from(users).where(eq(users.id, other.userId));
  expect(after?.isInstanceOperator).toBe(true);
  const removedNow = await harness.request(
    as("owner", { userId: other.userId }),
    "DELETE",
    `/v1/users/${operatorMembership.id}`,
  );
  expect(removedNow.status).toBe(200);
});

test("nobody changes their own membership", async () => {
  const { as } = vendor();
  const own = await membershipOf(as("owner"));
  const response = await harness.request(as("owner"), "PATCH", `/v1/users/${own.id}`, { role: "admin" });
  expect(response.status).toBe(403);
});

test("the role none is granted by invitation or role change with auth.productRoles", async () => {
  const { as } = vendor();
  const developer = await membershipOf(as("developer"));
  expect((await harness.request(as("owner"), "PATCH", `/v1/users/${developer.id}`, { role: "none" })).status).toBe(200);
  const invite = await harness.request(as("owner"), "POST", "/v1/invitations", { email: "n@none.test", role: "none" });
  expect(invite.status).toBe(201);
});

test("the operator moves only to an owner with a second factor", async () => {
  const { vendorId, as } = vendor();
  const operator = as("owner", { isOperator: true });
  await harness.request(operator, "GET", "/v1/me");
  const target = await harness.createUser({ vendorId, role: "owner" });
  const operatorMembership = await membershipOf(operator);
  await harness.db.update(users).set({ isInstanceOperator: false });
  await harness.db.update(users).set({ isInstanceOperator: true }).where(eq(users.id, operatorMembership.userId));
  const refused = await harness.request(operator, "POST", "/v1/operator", { userId: target.userId });
  expect(refused.status).toBe(403);
  expect(refused.json).toMatchObject({ code: "second_factor_required" });
});

test("removing a user keeps the invitations other people sent to their email", async () => {
  const { as } = vendor();
  const admin = await membershipOf(as("admin"));
  const [adminUser] = await harness.db.select().from(users).where(eq(users.id, admin.userId));
  await harness.request(as("owner"), "DELETE", `/v1/users/${admin.id}`);
  const invited = await harness.request(as("owner"), "POST", "/v1/invitations", {
    email: adminUser?.email ?? "",
    role: "viewer",
  });
  expect(invited.status).toBe(201);
  const pending = await harness.db
    .select()
    .from(invitations)
    .where(and(eq(invitations.email, adminUser?.email ?? ""), isNull(invitations.revokedAt)));
  expect(pending).toHaveLength(1);
});

test("the members of a vendor come oldest first, and the cursor walks them all once even with equal times", async () => {
  const { vendorId, as } = vendor();
  const owner = as("owner");
  await harness.request(owner, "GET", "/v1/me");
  for (let index = 0; index < 4; index++) {
    await harness.createUser({ vendorId, role: "viewer" });
  }
  const seen: string[] = [];
  let cursor: string | null = null;
  do {
    const query: string = cursor ? `?limit=2&cursor=${cursor}` : "?limit=2";
    const page = (await harness.request(owner, "GET", `/v1/users${query}`)).json as {
      data: { id: string; createdAt: string }[];
      nextCursor: string | null;
    };
    seen.push(...page.data.map((item) => `${item.createdAt}|${item.id}`));
    cursor = page.nextCursor;
  } while (cursor);
  expect(seen).toHaveLength(5);
  expect(new Set(seen).size).toBe(5);
  expect(seen).toEqual([...seen].sort());
});

test("inviting an owner needs a recent sign-in, like promoting one", async () => {
  const { as } = vendor();
  const stale = { authenticatedAt: new Date(harness.clock.now().getTime() - 3_600_000) };
  const refused = await harness.request(as("owner", stale), "POST", "/v1/invitations", {
    email: "owner-by-link@people.test",
    role: "owner",
  });
  expect(refused.status).toBe(403);
  expect(refused.json).toMatchObject({ code: "reauth_required" });
  expect(
    (
      await harness.request(as("owner", stale), "POST", "/v1/invitations", {
        email: "viewer@people.test",
        role: "viewer",
      })
    ).status,
  ).toBe(201);
  const fresh = await harness.request(as("owner"), "POST", "/v1/invitations", {
    email: "owner-by-link@people.test",
    role: "owner",
  });
  expect(fresh.status).toBe(201);
});

test("a social sign-in does not count as a reauthentication when the user has a password", async () => {
  const { vendorId, as } = vendor();
  const developer = await membershipOf(as("developer"));
  const owner = await harness.createUser({ vendorId, role: "owner" });
  const social = as("owner", { userId: owner.userId, authMethod: "github" });
  const refused = await harness.request(social, "PATCH", `/v1/users/${developer.id}`, { role: "owner" });
  expect(refused.status).toBe(403);
  expect(refused.json).toMatchObject({ code: "reauth_required" });
  const withPassword = await harness.request(
    as("owner", { userId: owner.userId }),
    "PATCH",
    `/v1/users/${developer.id}`,
    { role: "owner" },
  );
  expect(withPassword.status).toBe(200);
});

test("a social sign-in counts when the user has neither a password nor a passkey to prove it", async () => {
  const { as } = vendor();
  const developer = await membershipOf(as("developer"));
  const social = await harness.request(as("owner", { authMethod: "github" }), "PATCH", `/v1/users/${developer.id}`, {
    role: "owner",
  });
  expect(social.status).toBe(200);
});

test("demoting an owner revokes the owner invitations they sent, and an admin keeps the rest", async () => {
  const { vendorId, as } = vendor();
  const second = await membershipOf(as("admin"));
  expect((await harness.request(as("owner"), "PATCH", `/v1/users/${second.id}`, { role: "owner" })).status).toBe(200);
  const sender = as("owner", { userId: second.userId });
  expect(
    (await harness.request(sender, "POST", "/v1/invitations", { email: "o@people.test", role: "owner" })).status,
  ).toBe(201);
  expect(
    (await harness.request(sender, "POST", "/v1/invitations", { email: "d@people.test", role: "developer" })).status,
  ).toBe(201);
  expect((await harness.request(as("owner"), "PATCH", `/v1/users/${second.id}`, { role: "admin" })).status).toBe(200);
  const rows = await harness.db.select().from(invitations).where(eq(invitations.vendorId, vendorId));
  const byEmail = new Map(rows.map((row) => [row.email, row.revokedAt !== null]));
  expect(byEmail.get("o@people.test")).toBe(true);
  expect(byEmail.get("d@people.test")).toBe(false);
  expect((await harness.request(as("owner"), "PATCH", `/v1/users/${second.id}`, { role: "viewer" })).status).toBe(200);
  const after = await harness.db.select().from(invitations).where(eq(invitations.vendorId, vendorId));
  expect(after.every((row) => row.revokedAt !== null)).toBe(true);
});

test("an admin cannot transfer the ownership: the authorization rejects it before the proof of the owner", async () => {
  const { as } = vendor();
  const developer = await membershipOf(as("developer"));
  const staleAdmin = as("admin", { authenticatedAt: addHours(harness.clock.now(), -24) });
  const response = await harness.request(staleAdmin, "POST", `/v1/users/${developer.id}/transfer-ownership`);
  expect(response.status).toBe(403);
  expect(response.json).toMatchObject({ code: "forbidden", permission: "vendor:manage" });
  const listed = (await harness.request(as("owner"), "GET", "/v1/users")).json as {
    data: { id: string; role: string }[];
  };
  expect(listed.data.find((item) => item.id === developer.id)?.role).toBe("developer");
});

test("the user list tells who has a passkey, apart from the authenticator app", async () => {
  const { vendorId, as } = vendor();
  const owner = as("owner");
  await harness.request(owner, "GET", "/v1/me");
  const holder = await harness.createUser({ vendorId, role: "viewer" });
  await harness.db.insert(passkeys).values({
    id: newId("psk_", harness.clock.now()),
    name: "Laptop",
    userId: holder.userId,
    credentialID: random.bytes(16).toString("base64url"),
    publicKey: random.bytes(77).toString("base64"),
    counter: 0,
    deviceType: "multiDevice",
    backedUp: true,
  });
  const other = await harness.createUser({ vendorId, role: "viewer" });
  const listed = (await harness.request(owner, "GET", "/v1/users")).json as {
    data: { userId: string; hasPasskey: boolean; twoFactorEnabled: boolean }[];
  };
  const byId = new Map(listed.data.map((item) => [item.userId, item]));
  expect(byId.get(holder.userId)).toMatchObject({ hasPasskey: true, twoFactorEnabled: false });
  expect(byId.get(other.userId)?.hasPasskey).toBe(false);
});
