import { afterEach, expect, test } from "bun:test";
import { haNodes } from "@marquekey/db/enterprise/ha";
import { fixtureId, seededRandom } from "@marquekey/db/testing/fixtures";
import { count, eq } from "drizzle-orm";
import { activationFixtures } from "../activations/testing/activations.fixtures.ts";
import { type TestPrincipal, useHarness } from "../infra/testing.ts";
import { type OwnNode, prepareNodeJoin, recordNodeHeartbeat } from "./ha/ha.service.ts";
import { endCustomer, expectNotLicensed, unlicensedLab } from "./test/unlicensed.test-lab.ts";

const harness = useHarness("unlicensed_ha");
const lab = unlicensedLab(harness);
const fixtures = activationFixtures(harness);
const random = seededRandom("unlicensed-ha");
const operator: TestPrincipal = {
  vendorId: fixtureId(random, "ven_"),
  mode: "test",
  resellerId: null,
  isOperator: true,
};

afterEach(lab.reset);

const nodeOf = (roles: OwnNode["roles"]): OwnNode => ({
  id: fixtureId(random, "node_"),
  hostname: `host-${roles.join("-")}`,
  version: "1.0.0",
  roles,
});

const nodeRows = async () => (await harness.db.select({ n: count() }).from(haNodes))[0]?.n ?? 0;

test("running nodes keep heartbeating and nothing is removed without instance.ha", async () => {
  await harness.db.delete(haNodes);
  const first = nodeOf(["api"]);
  const second = nodeOf(["api", "worker"]);
  await recordNodeHeartbeat(harness.deps, first);
  await recordNodeHeartbeat(harness.deps, second);
  const locked = await lab.lock();
  const before = await nodeRows();
  harness.clock.advance(30_000);
  await recordNodeHeartbeat(locked.deps, first);
  await recordNodeHeartbeat(locked.deps, second);
  expect(await nodeRows()).toBe(before);
  const [row] = await harness.db.select().from(haNodes).where(eq(haNodes.id, first.id));
  expect(row).toBeDefined();
});

test("the node panel and the check answer 403 without instance.ha", async () => {
  const locked = await lab.lock();
  for (const path of ["/v1/instance-admin/nodes", "/v1/instance-admin/ha/check"]) {
    expectNotLicensed(await locked.app.request(operator, "GET", path), "instance.ha");
  }
});

test("ha join is refused without instance.ha and registers nothing", async () => {
  await harness.db.delete(haNodes);
  const locked = await lab.lock();
  await expect(prepareNodeJoin(locked.deps)).rejects.toMatchObject({ code: "feature_not_licensed" });
  expect(await nodeRows()).toBe(0);
});

test("an end customer instance keeps refreshing on a node without instance.ha", async () => {
  const setup = await fixtures.licensed();
  const customer = endCustomer(harness, setup);
  await customer.activate();
  const locked = await lab.lock();
  await customer.refresh(locked.app.request);
});
