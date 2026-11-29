import { beforeAll, beforeEach, expect, test } from "bun:test";
import { passkeys } from "@marquekey/db/passkeys";
import { fixtureId, seededRandom } from "@marquekey/db/testing/fixtures";
import { accounts } from "@marquekey/db/users";
import { newId } from "@marquekey/platform/ids";
import { AUTH_ROUTES } from "./auth-handler.ts";
import { type TestPrincipal, type TestUser, useHarness } from "./testing.ts";

const TEST_TIMEOUT = 60_000;
const OWN_TABLES = ["users", "accounts", "passkeys", "two_factors", "sessions", "email_change_requests"] as const;

const random = seededRandom("auth-routes");
const vendorA = fixtureId(random, "ven_");
const vendorB = fixtureId(random, "ven_");

const ATTACKERS: { label: string; principal: TestPrincipal }[] = [
  {
    label: "another member of the vendor",
    principal: { vendorId: vendorA, mode: "test", resellerId: null, role: "developer" },
  },
  { label: "a member of another vendor", principal: { vendorId: vendorB, mode: "test", resellerId: null } },
];

const harness = useHarness("auth_routes");

let victim: TestUser;
let victimIds: { passkeyId: string; accountId: string; credentialId: string };

const shapeOf = (value: unknown): unknown => {
  if (Array.isArray(value)) {
    return value.map(shapeOf);
  }
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, shapeOf(child)]));
  }
  return typeof value;
};

const ghostOf = (id: string) => `${id.slice(0, -1)}${id.endsWith("0") ? "1" : "0"}`;

async function victimRows(): Promise<string> {
  const rows: string[] = [];
  for (const table of OWN_TABLES) {
    const column = table === "users" ? "id" : "user_id";
    const found = await harness.sql.unsafe<{ row: string }[]>(
      `select row_to_json(t)::text as row from ${table} t where ${column} = $1 order by 1`,
      [victim.userId],
    );
    rows.push(...found.map(({ row }) => `${table}:${row}`));
  }
  return rows.join("\n");
}

function requestOf(route: string, ids: { passkeyId: string; accountId: string }) {
  const [method = "GET", template = "/"] = route.split(" ");
  const fields = {
    id: ids.passkeyId,
    passkeyId: ids.passkeyId,
    accountId: ids.accountId,
    providerId: "github",
    provider: "github",
    name: "Renamed",
    password: "not-the-password-1",
    currentPassword: "not-the-password-1",
    newPassword: "another-password-2",
    code: "000000",
  };
  const path = `/v1/auth${template.replace(":id", "github")}`;
  if (method === "GET") {
    return { method, path: `${path}?${new URLSearchParams(fields)}`, body: undefined };
  }
  return { method, path, body: fields };
}

beforeEach(() => {
  harness.clock.set(new Date());
});

beforeAll(async () => {
  harness.clock.set(new Date());
  victim = await harness.createUser({ vendorId: vendorA, role: "owner", withTotp: true });
  const now = harness.clock.now();
  const passkeyId = newId("psk_", now);
  const credentialId = random.bytes(16).toString("base64url");
  await harness.db.insert(passkeys).values({
    id: passkeyId,
    name: "Victim passkey",
    userId: victim.userId,
    credentialID: credentialId,
    publicKey: random.bytes(77).toString("base64"),
    counter: 0,
    deviceType: "multiDevice",
    backedUp: true,
  });
  const accountId = newId("lgn_", now);
  await harness.db.insert(accounts).values({
    id: accountId,
    accountId: "github-victim",
    providerId: "github",
    userId: victim.userId,
  });
  await harness.credentialHeaders({ vendorId: vendorA, mode: "test", resellerId: null, userId: victim.userId });
  victimIds = { passkeyId, accountId, credentialId };
});

test(
  "every better-auth route answers another user's ids like ids that never existed and changes nothing of that user",
  async () => {
    const before = await victimRows();
    const secrets = [victimIds.passkeyId, victimIds.accountId, victimIds.credentialId, victim.email, victim.userId];
    const failures: string[] = [];
    for (const { label, principal } of ATTACKERS) {
      for (const route of AUTH_ROUTES) {
        const real = requestOf(route, victimIds);
        const ghost = requestOf(route, {
          passkeyId: ghostOf(victimIds.passkeyId),
          accountId: ghostOf(victimIds.accountId),
        });
        const answer = await harness.request(principal, real.method, real.path, real.body);
        const ghostAnswer = await harness.request(principal, ghost.method, ghost.path, ghost.body);
        const shown = `${answer.text} ${answer.headers.get("location") ?? ""}`;
        const leaked = secrets.filter((secret) => shown.includes(secret));
        if (leaked.length > 0) {
          failures.push(`${route} as ${label} revealed ${leaked.join(", ")}`);
        }
        if (answer.status >= 500) {
          failures.push(`${route} as ${label} failed with ${answer.status}`);
        }
        const normalized = answer.text
          .replaceAll(victimIds.passkeyId, ghostOf(victimIds.passkeyId))
          .replaceAll(victimIds.accountId, ghostOf(victimIds.accountId));
        const isSame =
          answer.status < 400
            ? JSON.stringify(shapeOf(answer.json)) === JSON.stringify(shapeOf(ghostAnswer.json))
            : normalized === ghostAnswer.text;
        if (answer.status !== ghostAnswer.status || !isSame) {
          failures.push(
            `${route} as ${label} answered ${answer.status} ${answer.text} but ${ghostAnswer.status} ${ghostAnswer.text} for ids that never existed`,
          );
        }
      }
    }
    expect(failures).toEqual([]);
    expect(await victimRows()).toBe(before);
  },
  TEST_TIMEOUT,
);

test("the passkeys a member lists are only their own", async () => {
  for (const { principal } of ATTACKERS) {
    const listed = await harness.request(principal, "GET", "/v1/auth/passkey/list-user-passkeys");
    expect(listed.text).not.toContain(victimIds.passkeyId);
  }
  const own = await harness.request(
    { vendorId: vendorA, mode: "test", resellerId: null, userId: victim.userId },
    "GET",
    "/v1/auth/passkey/list-user-passkeys",
  );
  expect(own.text).toContain(victimIds.passkeyId);
});
