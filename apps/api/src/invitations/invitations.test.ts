import { expect, test } from "bun:test";
import { emailOutbox } from "@marquekey/db/emails";
import { instanceSettings } from "@marquekey/db/settings";
import { fixtureId, seededRandom } from "@marquekey/db/testing/fixtures";
import { eq } from "drizzle-orm";
import { TestBrowser, type TestPrincipal, useHarness } from "../infra/testing.ts";

const random = seededRandom("invitations");
const harness = useHarness("invitations");

function admin(): TestPrincipal {
  return harness.principal({ role: "admin" });
}

async function invite(principal: TestPrincipal, email: string, role = "developer") {
  const created = await harness.request(principal, "POST", "/v1/invitations", { email, role });
  expect(created.status).toBe(201);
  const rows = await harness.db.select().from(emailOutbox).where(eq(emailOutbox.vendorId, principal.vendorId));
  const opened = await Promise.all(
    rows.map(async (row) => ({
      queued: row,
      payload: JSON.parse(
        await harness.deps.secrets.open(
          harness.db,
          row.vendorId ? { vendorId: row.vendorId } : "instance",
          row.payloadEnc,
          `email_outbox:${row.id}`,
        ),
      ) as {
        to: string;
        text: string;
      },
    })),
  );
  const found = opened.find((candidate) => candidate.payload.to === email.toLowerCase());
  if (!found) {
    throw new Error("the invitation did not queue an email");
  }
  const { queued, payload } = found;
  const token = /token=(mk_inv_[A-Za-z0-9_-]+)/.exec(payload.text)?.[1] ?? "";
  return { invitation: created.json as { id: string }, payload, token, queued };
}

test("an invitation queues a sealed email with a one-time mk_inv_ link and is not stored in clear", async () => {
  const principal = admin();
  const { invitation, payload, token, queued } = await invite(principal, "Person@Example.test");
  expect(payload.to).toBe("person@example.test");
  expect(token.startsWith("mk_inv_")).toBe(true);
  expect(queued.payloadEnc).not.toContain(token);
  expect(queued.vendorId).toBe(principal.vendorId);
  const listed = await harness.request(principal, "GET", "/v1/invitations");
  expect(listed.text).toContain(invitation.id);
  expect(listed.text).not.toContain(token);
});

test("accepting creates the user with the invited role once; the link does not work twice", async () => {
  const principal = admin();
  const { token } = await invite(principal, "joiner@example.test", "sales");
  const lookup = await harness.request(null, "POST", "/v1/invitations/lookup", { token });
  expect(lookup.json).toMatchObject({ email: "joiner@example.test", role: "sales", hasAccount: false });
  const accepted = await harness.request(null, "POST", "/v1/invitations/accept", {
    token,
    name: "Joiner",
    password: "a long enough password",
  });
  expect(accepted.status).toBe(200);
  expect(accepted.json).toMatchObject({ email: "joiner@example.test", role: "sales", vendorId: principal.vendorId });
  const again = await harness.request(null, "POST", "/v1/invitations/accept", { token, password: "another password!" });
  expect(again.status).toBe(400);
  expect(again.json).toMatchObject({ code: "invalid_invitation" });
  const browser = new TestBrowser(harness.app, "192.0.2.10");
  const signIn = await browser.request("POST", "/v1/auth/sign-in/email", {
    email: "joiner@example.test",
    password: "a long enough password",
  });
  expect(signIn.status).toBe(200);
  const gated = await browser.request("GET", "/v1/users");
  expect(gated.json).toMatchObject({ code: "second_factor_required" });
});

test("an expired or revoked invitation is not valid", async () => {
  const principal = admin();
  const expiring = await invite(principal, "late@example.test");
  harness.clock.advance(8 * 86_400_000);
  const late = await harness.request(null, "POST", "/v1/invitations/accept", {
    token: expiring.token,
    password: "a long enough password",
  });
  expect(late.json).toMatchObject({ code: "invalid_invitation" });
  harness.clock.advance(-8 * 86_400_000);
  const revoked = await invite(principal, "revoked@example.test");
  expect((await harness.request(principal, "DELETE", `/v1/invitations/${revoked.invitation.id}`)).status).toBe(200);
  const answer = await harness.request(null, "POST", "/v1/invitations/lookup", { token: revoked.token });
  expect(answer.json).toMatchObject({ code: "invalid_invitation" });
});

test("a person who already has an account signs in before accepting, and only for their own email", async () => {
  const principal = admin();
  const existing = await harness.createUser({ vendorId: fixtureId(random, "ven_"), role: "viewer" });
  const { token } = await invite(principal, existing.email);
  const anonymous = await harness.request(null, "POST", "/v1/invitations/accept", {
    token,
    password: "a long enough password",
  });
  expect(anonymous.json).toMatchObject({ code: "user_exists" });
  const someoneElse = await harness.request(
    { vendorId: principal.vendorId, mode: "test", resellerId: null, role: "viewer" },
    "POST",
    "/v1/invitations/accept",
    { token },
  );
  expect(someoneElse.status).toBe(403);
  const own = await harness.request(
    { vendorId: principal.vendorId, mode: "test", resellerId: null, userId: existing.userId },
    "POST",
    "/v1/invitations/accept",
    { token },
  );
  expect(own.status).toBe(200);
});

test("inviting someone who is already a member answers user_exists", async () => {
  const principal = admin();
  const member = await harness.createUser({ vendorId: principal.vendorId, role: "viewer" });
  const response = await harness.request(principal, "POST", "/v1/invitations", { email: member.email, role: "viewer" });
  expect(response.status).toBe(409);
  expect(response.json).toMatchObject({ code: "user_exists", setting: "email" });
});

test("an invitation accepted with a session needs the second factor when the user has one", async () => {
  const principal = admin();
  const existing = await harness.createUser({ vendorId: fixtureId(random, "ven_"), role: "viewer", withTotp: true });
  const { token } = await invite(principal, existing.email);
  const pending = await harness.request(
    { vendorId: principal.vendorId, mode: "test", resellerId: null, userId: existing.userId, hasSecondFactor: false },
    "POST",
    "/v1/invitations/accept",
    { token },
  );
  expect(pending.status).toBe(403);
});

test("the lookup limit per address comes from the setting invitations.lookupPerIpPerMinute", async () => {
  await harness.db
    .insert(instanceSettings)
    .values({ key: "invitations.lookupPerIpPerMinute", value: 5 })
    .onConflictDoUpdate({ target: instanceSettings.key, set: { value: 5 } });
  const statuses: number[] = [];
  for (let attempt = 0; attempt < 6; attempt++) {
    const response = await harness.request(
      null,
      "POST",
      "/v1/invitations/lookup",
      { token: "mk_inv_x" },
      { ip: "192.0.2.77" },
    );
    statuses.push(response.status);
  }
  expect(statuses.slice(0, 5).every((status) => status === 400)).toBe(true);
  expect(statuses[5]).toBe(429);
});
