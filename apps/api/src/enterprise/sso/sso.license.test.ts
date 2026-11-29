import { afterAll, beforeEach, expect, test } from "bun:test";
import { ssoConnections, ssoIdentities } from "@marquekey/db/enterprise/sso";
import { instanceLicense } from "@marquekey/db/instance";
import { sessions } from "@marquekey/db/sessions";
import { fixtureId, seededRandom } from "@marquekey/db/testing/fixtures";
import { users } from "@marquekey/db/users";
import { eq } from "drizzle-orm";
import { AUTHZ_MATRIX } from "../../infra/authz.registry.ts";
import { ROUTE_MODULES } from "../../infra/routes.registry.ts";
import { type TestPrincipal, useHarness } from "../../infra/testing.ts";
import { type MarquekeyIssuer, startMarquekeyIssuer } from "../../license/license.test-lab.ts";
import {
  createSsoLab,
  createSsoWorld,
  errorOf,
  type LabBrowser,
  type SsoWorld,
  worldOver,
} from "./test/sso.test-lab.ts";

const harness = useHarness("sso_license");
const random = seededRandom("sso:license");
const issuers: MarquekeyIssuer[] = [];
let licensed: SsoWorld;

afterAll(async () => {
  await Promise.all(issuers.splice(0).map((issuer) => issuer.close()));
});

beforeEach(async () => {
  licensed ??= createSsoWorld(harness);
  await licensed.resetRateLimits();
});

async function lockedWorld() {
  const issuer = await startMarquekeyIssuer(harness.clock.now);
  issuers.push(issuer);
  return {
    issuer,
    world: worldOver(harness, licensed.deps.outbound, licensed.routes, { marquekeyPublicKeys: [issuer.publicKey] }),
  };
}

function codeOf(response: { body: unknown }) {
  return (response.body as { code?: string; capability?: string } | null)?.code;
}

function vendorRead(client: LabBrowser) {
  return client.request<{ code?: string }>("GET", "/v1/products", { headers: { "marquekey-mode": "test" } });
}

test("without auth.sso the linked identities keep signing in, nobody new is linked or created, the password sign-in comes back and the administration closes", async () => {
  const lab = await createSsoLab(harness, licensed, { slug: "nolic" });
  const { connection } = await lab.activeConnection();
  const spare = await lab.createConnection(await lab.ownerBrowser(), { name: "spare", domainIds: [] });
  expect(spare.status, spare.text).toBe(201);
  const policy = await (await lab.ownerBrowser()).request("PUT", "/v1/auth-policy", {
    body: { sessionMaxAgeHours: null, sessionIdleMinutes: null, ssoRequired: true },
  });
  expect(policy.status, policy.text).toBe(200);
  const oli = licensed.browser();
  await lab.login(oli, connection.id, { sub: "oli", email: "oli@nolic.test" });
  const nia = await lab.member("developer");
  await harness.db.update(users).set({ email: "nia@nolic.test" }).where(eq(users.id, nia.user.userId));
  expect(codeOf(await vendorRead(nia.browser))).toBe("sso_required");

  const { world } = await lockedWorld();
  const signedIn = async (client: LabBrowser) => {
    const moved = world.browser();
    for (const [name, value] of client.cookies) {
      moved.cookies.set(name, value);
    }
    return moved;
  };
  const oliLocked = await signedIn(oli);
  expect((await vendorRead(oliLocked)).status, "the SSO session of a linked identity stays").toBe(200);
  const again = world.browser();
  const relogin = await lab.callback(
    again,
    lab.idp.authorize((await lab.start(again, { connectionId: connection.id, purpose: "login" })).location, {
      sub: "oli",
      email: "oli@nolic.test",
    }),
  );
  expect(relogin.headers.get("location"), relogin.text).toBe("/dashboard");
  expect((await vendorRead(again)).status).toBe(200);

  const newcomer = world.browser();
  const started = await lab.start(newcomer, { connectionId: connection.id, purpose: "login" });
  const refused = await lab.callback(
    newcomer,
    lab.idp.authorize(started.location, { sub: "new", email: "new@nolic.test" }),
  );
  expect(errorOf(refused)).toBe("feature_not_licensed");
  expect(await harness.db.select().from(users).where(eq(users.email, "new@nolic.test"))).toHaveLength(0);

  const niaLocked = await signedIn(nia.browser);
  expect((await vendorRead(niaLocked)).status, "sso_required is not enforced without the license").toBe(200);

  const owner = await signedIn(await lab.ownerBrowser());
  const path = `/v1/sso/connections/${connection.id}`;
  expect((await owner.request("GET", "/v1/sso/connections")).status).toBe(200);
  expect((await owner.request("GET", path)).status).toBe(200);
  const closed = [
    await owner.request("POST", "/v1/sso/connections", {
      body: { protocol: "oidc", name: "x", issuer: lab.idp.issuer, clientId: lab.idp.clientId, clientSecret: "s" },
    }),
    await owner.request("PATCH", path, { body: { protocol: "oidc", name: "renamed" } }),
    await owner.request("POST", "/v1/sso/test-results/ssi_01J0000000000000000000000"),
    await owner.request("POST", `/v1/sso/connections/${spare.body.id}/activate`),
    await owner.request("DELETE", path),
    await owner.request("PUT", "/v1/auth-policy", {
      body: { sessionMaxAgeHours: null, sessionIdleMinutes: null, ssoRequired: false },
    }),
  ];
  for (const response of closed.slice(0, 5)) {
    expect([response.status, codeOf(response)], response.text).toEqual([403, "feature_not_licensed"]);
  }
  expect(closed[5]?.status, "turning the requirement off always works").toBe(200);
  const testStart = await lab.start(owner, { connectionId: spare.body.id, purpose: "test" });
  expect(codeOf(testStart.response)).toBe("feature_not_licensed");
  const [kept] = await harness.db.select().from(ssoConnections).where(eq(ssoConnections.id, connection.id));
  expect(kept?.status).toBe("active");
  const disabled = await owner.request<{ status: string }>("POST", `${path}/disable`);
  expect([disabled.status, disabled.body.status], "disabling stays open: it only cuts access").toEqual([
    200,
    "disabled",
  ]);
  expect(await harness.db.select().from(sessions).where(eq(sessions.ssoConnectionId, connection.id))).toHaveLength(0);
});

test("the sso.users limit stops the next new identity with 409, two first logins in the last place leave one, and lowering it never unlinks anybody", async () => {
  const lab = await createSsoLab(harness, licensed, { slug: "limits" });
  const { connection } = await lab.activeConnection();
  const { issuer, world } = await lockedWorld();
  const install = async (limit: number) => {
    const operator: TestPrincipal = {
      vendorId: fixtureId(random, "ven_"),
      mode: "test",
      resellerId: null,
      isOperator: true,
    };
    const app = harness.withRoutes(ROUTE_MODULES, AUTHZ_MATRIX, world.deps);
    const offline = await app.request(operator, "POST", "/v1/marquekey-license/offline-request", {
      licenseKey: "mk_lic_live_correct-horse-battery-staple",
    });
    const bundle = await issuer.answer((offline.json as { request: string }).request, "file", {
      features: ["auth.sso"],
      limits: { "sso.users": limit },
    });
    const installed = await app.request(operator, "POST", "/v1/marquekey-license/install", { bundle });
    expect(installed.status, installed.text).toBe(200);
  };
  try {
    await install(3);
    const login = async (sub: string) => {
      const browser = world.browser();
      const started = await lab.start(browser, { connectionId: connection.id, purpose: "login" });
      return lab.callback(browser, lab.idp.authorize(started.location, { sub, email: `${sub}@limits.test` }));
    };
    expect((await login("one")).headers.get("location")).toBe("/dashboard");
    expect((await login("two")).headers.get("location")).toBe("/dashboard");
    const results = await Promise.all([login("three"), login("four")]);
    expect(results.map((result) => result.headers.get("location")).sort()).toEqual([
      "/dashboard",
      "/dashboard/sso/error?error=marquekey_limit_reached",
    ]);
    expect(errorOf(await login("five"))).toBe("marquekey_limit_reached");
    const linked = async () =>
      (await harness.db.select().from(ssoIdentities).where(eq(ssoIdentities.ssoConnectionId, connection.id))).length;
    expect(await linked()).toBe(3);
    await install(1);
    expect(await linked(), "lowering the limit unlinks nobody").toBe(3);
    expect((await login("one")).headers.get("location"), "a linked identity still signs in").toBe("/dashboard");
  } finally {
    await harness.db.delete(instanceLicense);
  }
});
