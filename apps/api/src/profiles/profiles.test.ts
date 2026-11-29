import { expect, test } from "bun:test";
import { isDeepStrictEqual } from "node:util";
import { cloudPlanPrices, cloudPlans, cloudPlanVersions } from "@marquekey/db/cloud-plans";
import { API_ROLE, WORKER_ROLE } from "@marquekey/db/rls";
import { instanceSettings } from "@marquekey/db/settings";
import { fixtureId, seededRandom } from "@marquekey/db/testing/fixtures";
import { SETTINGS } from "@marquekey/platform/settings";
import { asc, eq } from "drizzle-orm";
import { runCommand } from "../admin.ts";
import { type AdminIo, discoverAdminCommands } from "../infra/admin.registry.ts";
import { instanceSetting } from "../infra/settings.ts";
import { type TestPrincipal, useHarness } from "../infra/testing.ts";
import { PROFILE_KEY_LIST, PROFILES, type ProfileName } from "./profiles.defaults.ts";

const harness = useHarness("profiles");
const commands = await discoverAdminCommands();

function io() {
  const out: string[] = [];
  const err: string[] = [];
  const handle: AdminIo = { out: (line) => out.push(line), err: (line) => err.push(line), stdin: async () => "" };
  return { out, err, handle };
}

test("both profiles define every profile key with a value that passes its setting", () => {
  expect(Object.keys(PROFILES.cloud).sort()).toEqual(Object.keys(PROFILES.selfhosted).sort());
  expect(Object.keys(PROFILES.cloud).sort()).toEqual([...PROFILE_KEY_LIST].sort());
  for (const profile of Object.keys(PROFILES) as ProfileName[]) {
    for (const key of PROFILE_KEY_LIST) {
      expect(SETTINGS[key].schema.safeParse(PROFILES[profile][key]).success).toBe(true);
    }
  }
});

test("self-hosted equals the defaults of the catalog and cloud differs only where the spec says", () => {
  for (const key of PROFILE_KEY_LIST) {
    expect(PROFILES.selfhosted[key]).toEqual(SETTINGS[key].default);
  }
  const differing = PROFILE_KEY_LIST.filter((key) => !isDeepStrictEqual(PROFILES.cloud[key], PROFILES.selfhosted[key]));
  expect(differing.sort()).toEqual([
    "cloud.plans.enforced",
    "cloud.vendorHostDomain",
    "instance.profile",
    "signup.blockedEmailDomains",
    "signup.enabled",
  ]);
  expect(PROFILES.cloud["webhooks.allowPrivateTargets"]).toBe(false);
  expect(PROFILES.cloud["signup.enabled"]).toBe(true);
  expect(PROFILES.selfhosted["signup.enabled"]).toBe(false);
});

const operator: TestPrincipal = {
  vendorId: fixtureId(seededRandom("profiles"), "ven_"),
  mode: "test",
  resellerId: null,
  role: "owner",
  isOperator: true,
};

const patch = (name: string, value: unknown) =>
  harness.request(operator, "PATCH", "/v1/settings/instance", { changes: [{ name, value }] });

test("seed-cloud writes the cloud profile once and keeps what the operator changed afterwards", async () => {
  const first = io();
  expect(await runCommand(harness.deps, ["seed-cloud"], first.handle, commands)).toBe(0);
  expect(first.out[0]).toContain("instance.profile");
  for (const key of PROFILE_KEY_LIST) {
    expect(await instanceSetting(harness.db, key)).toEqual(PROFILES.cloud[key]);
  }
  expect((await patch("signup.blockedEmailDomains", ["example.org"])).status).toBe(200);
  const second = io();
  expect(await runCommand(harness.deps, ["seed-cloud"], second.handle, commands)).toBe(0);
  expect(second.out[0]).toBe("the cloud profile was already seeded");
  expect(await instanceSetting(harness.db, "signup.blockedEmailDomains")).toEqual(["example.org"]);
});

test("seed-cloud seeds the plans of 05 4.5 once, with Dev free and its limits", async () => {
  const seeded = await harness.db.select().from(cloudPlans).orderBy(asc(cloudPlans.position));
  expect(seeded.map((plan) => plan.key)).toEqual(["dev", "starter", "growth", "scale", "enterprise", "internal"]);
  expect(await harness.db.select().from(cloudPlanVersions)).toHaveLength(6);
  const [dev] = await harness.db
    .select()
    .from(cloudPlanVersions)
    .innerJoin(cloudPlans, eq(cloudPlans.id, cloudPlanVersions.planId))
    .where(eq(cloudPlans.key, "dev"));
  expect(dev?.cloud_plan_versions).toMatchObject({
    maxActiveLicenses: 100,
    maxProducts: 1,
    maxUsers: 1,
    maxDomains: 0,
    capabilities: ["usage.metering", "data.portability"],
    poweredBy: true,
    customDomains: false,
  });
  expect((await harness.db.select().from(cloudPlanPrices)).map((price) => price.amount).sort((a, b) => a - b)).toEqual([
    2_900, 9_900, 27_840, 29_900, 95_040, 287_040,
  ]);
});

test("seed-cloud leaves the database roles of row level security with their grants on every table", async () => {
  const roles = await harness.sql<{ name: string; bypass: boolean; login: boolean }[]>`
    select rolname as name, rolbypassrls as bypass, rolcanlogin as login from pg_roles
    where rolname in (${API_ROLE}, ${WORKER_ROLE}) order by rolname`;
  expect([...roles]).toEqual([
    { name: API_ROLE, bypass: false, login: false },
    { name: WORKER_ROLE, bypass: true, login: false },
  ]);
  const ungranted = await harness.sql<{ table: string }[]>`
    select relname as table from pg_class where relnamespace = 'public'::regnamespace and relkind in ('r', 'p')
      and not (has_table_privilege(${API_ROLE}, oid, 'select, insert, update, delete')
        and has_table_privilege(${WORKER_ROLE}, oid, 'select, insert, update, delete'))`;
  expect([...ungranted]).toEqual([]);
});

test("the API rejects writing the profile and the keys the profile decides", async () => {
  for (const [name, value] of [
    ["instance.profile", "cloud"],
    ["signup.enabled", true],
    ["cloud.plans.enforced", true],
  ] as const) {
    expect((await patch(name, value)).status).toBe(400);
  }
  expect(await instanceSetting(harness.db, "instance.profile")).toBe("cloud");
});

test("in cloud, private webhook targets, private SMTP hosts and the backups of the instance cannot be turned on", async () => {
  expect((await patch("webhooks.allowPrivateTargets", true)).status).toBe(400);
  expect((await patch("webhooks.allowPrivateTargets", false)).status).toBe(200);
  expect((await patch("emails.smtpAllowPrivateHosts", true)).status).toBe(400);
  expect((await patch("emails.smtpAllowPrivateHosts", false)).status).toBe(200);
  expect((await patch("backups.retentionCount", 30)).status).toBe(400);
  expect((await patch("idempotency.ttlSeconds", 48 * 3_600)).status).toBe(200);
});

test("an instance that already has its owner under another profile cannot be seeded as cloud", async () => {
  await harness.db.delete(instanceSettings);
  await patch("idempotency.ttlSeconds", 24 * 3_600);
  const run = io();
  expect(await runCommand(harness.deps, ["seed-cloud"], run.handle, commands)).toBe(1);
  expect(await instanceSetting(harness.db, "instance.profile")).toBe("selfhosted");
});
