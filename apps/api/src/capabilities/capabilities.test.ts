import { afterEach, expect, test } from "bun:test";
import { z } from "@hono/zod-openapi";
import { events } from "@marquekey/db/events";
import { instanceLicense } from "@marquekey/db/instance";
import { instanceSettings } from "@marquekey/db/settings";
import { fixtureId, seededRandom } from "@marquekey/db/testing/fixtures";
import { CAPABILITIES } from "@marquekey/platform/capabilities";
import { eq } from "drizzle-orm";
import { AUTHZ_MATRIX } from "../infra/authz.registry.ts";
import { requireSession } from "../infra/authz.ts";
import type { App, Deps } from "../infra/context.ts";
import { type Capability, defineRoute, json } from "../infra/http.ts";
import { ROUTE_MODULES } from "../infra/routes.registry.ts";
import { type TestPrincipal, useHarness } from "../infra/testing.ts";
import { DAY, type MarquekeyIssuer, startMarquekeyIssuer } from "../license/license.test-lab.ts";
import { assertWithinLimit, capabilityLimit, capabilityStatus } from "./capabilities.service.ts";

const harness = useHarness("capabilities");
const random = seededRandom("capabilities");
const operator: TestPrincipal = {
  vendorId: fixtureId(random, "ven_"),
  mode: "test",
  resellerId: null,
  isOperator: true,
};
const member: TestPrincipal = { vendorId: fixtureId(random, "ven_"), mode: "test", resellerId: null, role: "viewer" };
const ALL = Object.keys(CAPABILITIES) as Capability[];

const gated = {
  file: "capabilities/gated.routes.ts",
  registerRoutes(app: App) {
    for (const capability of ALL) {
      const route = defineRoute({
        method: "get",
        path: `/v1/gated/${capability}`,
        operationId: `gated.${capability.replace(/\.(\w)/g, (_, letter: string) => letter.toUpperCase())}`,
        policy: requireSession,
        capability,
        responses: { 200: json(z.object({ ok: z.boolean() })) },
      });
      app.openapi(route, (c) => c.json({ ok: true }, 200));
    }
  },
};

let issuers: MarquekeyIssuer[] = [];

afterEach(async () => {
  await Promise.all(issuers.map((issuer) => issuer.close()));
  issuers = [];
  await harness.db.delete(instanceLicense);
  await harness.db.delete(instanceSettings).where(eq(instanceSettings.key, "ownLicense.expiringNoticeDays"));
});

function appWith(deps: Deps) {
  const { request } = harness.withRoutes([...ROUTE_MODULES, gated], AUTHZ_MATRIX, deps);
  const open = async (capability: Capability, principal: TestPrincipal | null = member) => {
    const response = await request(principal, "GET", `/v1/gated/${capability}`);
    return { status: response.status, body: response.json as Record<string, unknown> };
  };
  const list = async () =>
    (await request(member, "GET", "/v1/capabilities")).json as {
      state: string;
      upgradeUrl: string;
      items: { capability: string; status: string; limitKey: string | null; limit: number | null }[];
    };
  return { request, open, list };
}

async function withKey(
  features: string[] = ["auth.sso", "resellers.issuers"],
  limits = { resellers: 2 },
  claims: Parameters<MarquekeyIssuer["answer"]>[2] = {},
) {
  const issuer = await startMarquekeyIssuer(harness.clock.now);
  issuers.push(issuer);
  const deps: Deps = { ...harness.deps, marquekeyPublicKeys: [issuer.publicKey] };
  const app = appWith(deps);
  const install = async () => {
    const offline = await app.request(operator, "POST", "/v1/marquekey-license/offline-request", {
      licenseKey: "mk_lic_live_correct-horse-battery-staple",
    });
    const { request } = offline.json as { request: string };
    const bundle = await issuer.answer(request, "file", { ...claims, features, limits });
    expect((await app.request(operator, "POST", "/v1/marquekey-license/install", { bundle })).status).toBe(200);
  };
  return { deps, issuer, install, ...app };
}

test("in POC every capability is enabled, without limits, and its routes answer", async () => {
  const { open, list } = appWith(harness.deps);
  for (const capability of ALL) {
    expect((await open(capability)).status).toBe(200);
  }
  const listed = await list();
  expect(listed.state).toBe("poc");
  expect(listed.items.map((item) => item.capability).sort()).toEqual([...ALL].sort());
  expect(listed.items.every((item) => item.status === "enabled" && item.limit === null)).toBe(true);
  expect(await capabilityLimit(harness.deps, "resellers", member.vendorId)).toBeNull();
});

test("with the key and no license every capability answers 403 feature_not_licensed after the policy", async () => {
  const { open, list } = await withKey();
  expect((await open("auth.sso", null)).status).toBe(401);
  for (const capability of ALL) {
    const refused = await open(capability);
    expect(refused.status).toBe(403);
    expect(refused.body).toMatchObject({
      code: "feature_not_licensed",
      capability,
      upgradeUrl: "https://marquekey.com/pricing",
    });
  }
  const listed = await list();
  expect(listed.state).toBe("unlicensed");
  expect(listed.items.every((item) => item.status === "locked")).toBe(true);
});

test("a valid license turns on only its capabilities, with its limits or unlimited", async () => {
  const { open, list, install, deps } = await withKey();
  await install();
  expect((await open("auth.sso")).status).toBe(200);
  expect((await open("resellers.issuers")).status).toBe(200);
  expect((await open("trust.kms")).status).toBe(403);
  const items = Object.fromEntries((await list()).items.map((item) => [item.capability, item]));
  expect(items["auth.sso"]).toMatchObject({ status: "enabled", limitKey: "sso.users", limit: null });
  expect(items["resellers.issuers"]).toMatchObject({ status: "enabled", limitKey: "resellers", limit: 2 });
  expect(items["trust.kms"]).toMatchObject({ status: "locked", limit: null });
  expect(await capabilityStatus(deps, "instance.ha", null)).toBe("locked");
});

test("grace keeps the capabilities on, an expired license turns them off and nothing is deleted", async () => {
  const { open, install, list } = await withKey();
  await install();
  harness.clock.advance(31 * DAY * 1000);
  expect((await list()).state).toBe("grace");
  expect((await open("auth.sso")).status).toBe(200);
  harness.clock.advance(14 * DAY * 1000);
  expect((await list()).state).toBe("expired");
  expect((await open("auth.sso")).status).toBe(403);
  expect(await harness.db.select().from(instanceLicense)).toHaveLength(1);
});

test("a revoked issuer turns the capabilities off", async () => {
  const { open, install, issuer, request } = await withKey();
  await install();
  await issuer.revokeIssuer();
  expect((await request(operator, "POST", "/v1/marquekey-license/refresh")).status).toBe(200);
  expect((await open("auth.sso")).status).toBe(403);
});

test("passing a limit blocks only the next one with 409 and records capability.limit_reached", async () => {
  const { install, deps } = await withKey();
  await install();
  const { userId } = await harness.createUser({ vendorId: member.vendorId, role: "owner" });
  const actor = { type: "user", id: userId } as const;
  await assertWithinLimit(deps, { vendorId: member.vendorId, limitKey: "resellers", used: 1, actor });
  await assertWithinLimit(deps, { vendorId: member.vendorId, limitKey: "sso.users", used: 500, actor });
  await assertWithinLimit(harness.deps, { vendorId: member.vendorId, limitKey: "resellers", used: 500, actor });
  const failure = await assertWithinLimit(deps, {
    vendorId: member.vendorId,
    limitKey: "resellers",
    used: 2,
    actor,
  }).catch((error: unknown) => error);
  expect(failure).toMatchObject({
    code: "marquekey_limit_reached",
    extra: { limitKey: "resellers", limit: 2, used: 2, upgradeUrl: "https://marquekey.com/pricing" },
  });
  const recorded = await harness.db
    .select({ data: events.data })
    .from(events)
    .where(eq(events.action, "capability.limit_reached"));
  expect(recorded.map((row) => row.data)).toEqual([{ limitKey: "resellers", limit: 2, used: 2 }]);
});

test("the own license notice reaches the operator and the owner, never another member, and follows its window", async () => {
  const owner: TestPrincipal = { vendorId: member.vendorId, mode: "test", resellerId: null, role: "owner" };
  const { install, request } = await withKey();
  const noticeFor = async (principal: TestPrincipal) =>
    ((await request(principal, "GET", "/v1/capabilities")).json as { notice: unknown }).notice;
  await install();
  const endsAt = new Date(harness.clock.now().getTime() + 30 * DAY * 1000).toISOString();
  expect(await noticeFor(operator)).toEqual({ kind: "expiring", endsAt });
  expect(await noticeFor(owner)).toEqual({ kind: "expiring", endsAt });
  expect(await noticeFor(member)).toBeNull();
  await harness.db.insert(instanceSettings).values({ key: "ownLicense.expiringNoticeDays", value: 10 });
  expect(await noticeFor(operator)).toBeNull();
  harness.clock.advance(31 * DAY * 1000);
  const graceUntil = new Date(Date.parse(endsAt) + 14 * DAY * 1000).toISOString();
  expect(await noticeFor(owner)).toEqual({ kind: "grace", endsAt: graceUntil });
  expect(await noticeFor(member)).toBeNull();
});

test("the own license notice counts to the end of the contract, not to the next document", async () => {
  const start = Math.floor(harness.clock.now().getTime() / 1000);
  const { install, request } = await withKey(undefined, undefined, { cte: start + 200 * DAY });
  await install();
  const notice = async () => ((await request(operator, "GET", "/v1/capabilities")).json as { notice: unknown }).notice;
  expect(await notice()).toBeNull();
  harness.clock.advance(25 * DAY * 1000);
  expect(await notice()).toBeNull();
});
