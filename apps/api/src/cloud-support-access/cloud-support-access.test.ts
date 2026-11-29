import { beforeAll, expect, test } from "bun:test";
import { supportAccessGrants } from "@marquekey/db/cloud-vendors";
import { events } from "@marquekey/db/events";
import { notificationEvents } from "@marquekey/db/notifications";
import { makeCustomer } from "@marquekey/db/testing/customers.factory";
import { createFixtureContext } from "@marquekey/db/testing/fixtures";
import { makeLicense } from "@marquekey/db/testing/licenses.factory";
import { makePlan } from "@marquekey/db/testing/plans.factory";
import { makeProduct } from "@marquekey/db/testing/products.factory";
import { and, eq } from "drizzle-orm";
import { type BillingLab, openBillingLab } from "../cloud-billing/test/cloud-billing.lab.ts";
import { type TestPrincipal, useHarness } from "../infra/testing.ts";

const harness = useHarness("cloud_support_access");
let lab: BillingLab;
let seeds = 0;
const HOUR_MS = 3_600_000;
const OPERATOR: TestPrincipal = {
  vendorId: "ven_01JB7P9K2AQ3XWZ4Y5V6T7S8R1",
  mode: "test",
  resellerId: null,
  role: "owner",
  isOperator: true,
};

beforeAll(async () => {
  lab = await openBillingLab(harness);
});

type Json = Record<string, unknown>;
const codeOf = (response: { json: unknown }) => (response.json as { code?: string } | null)?.code;

async function vendorWithData() {
  const owner = await lab.vendorOn();
  seeds += 1;
  const ctx = createFixtureContext(harness.sql, {
    seed: `support-access:${seeds}`,
    tenant: { vendorId: owner.vendorId, mode: "live" },
  });
  await makeProduct(ctx);
  const plan = await makePlan(ctx);
  const customer = await makeCustomer(ctx);
  await makeLicense(ctx, { plan, customer });
  return owner;
}

async function request(vendorId: string, input: { reason?: string; durationHours?: number } = {}) {
  const response = await lab.client.request(OPERATOR, "POST", `/v1/cloud/operator/vendors/${vendorId}/support-access`, {
    reason: "Customer reported failing activations",
    durationHours: 4,
    ...input,
  });
  return { response, grant: response.json as Json };
}

async function approved(owner: TestPrincipal, input: { durationHours?: number } = {}) {
  const { grant } = await request(owner.vendorId, input);
  const approve = await lab.client.request(owner, "POST", `/v1/cloud/support-access/${grant.id}/approve`);
  expect(approve.status).toBe(200);
  return grant.id as string;
}

const view = (grantId: string, resource: string) =>
  lab.client.request(OPERATOR, "GET", `/v1/cloud/operator/support-access/${grantId}/${resource}`);

async function auditOf(vendorId: string, action: string) {
  return harness.db
    .select()
    .from(events)
    .where(and(eq(events.vendorId, vendorId), eq(events.action, action)));
}

test("without the approval of an owner nothing is readable", async () => {
  const owner = await vendorWithData();
  const { response, grant } = await request(owner.vendorId);
  expect(response.status).toBe(200);
  expect(grant.state).toBe("pending");
  for (const resource of ["products", "plans", "licenses", "activations", "events", "webhook-deliveries"]) {
    const denied = await view(grant.id as string, resource);
    expect([denied.status, codeOf(denied)]).toEqual([403, "support_access_inactive"]);
  }
  expect(await auditOf(owner.vendorId, "support_access.viewed")).toHaveLength(0);
});

test("the request tells the owners and a second one is refused while the first is open", async () => {
  const owner = await vendorWithData();
  const { grant } = await request(owner.vendorId);
  const notices = await harness.db
    .select()
    .from(notificationEvents)
    .where(
      and(eq(notificationEvents.vendorId, owner.vendorId), eq(notificationEvents.type, "support_access.requested")),
    );
  expect(notices).toHaveLength(1);
  expect(notices[0]?.subjectRef).toBe(owner.vendorId);
  const again = await request(owner.vendorId);
  expect([again.response.status, codeOf(again.response)]).toEqual([409, "support_access_pending"]);
  const listed = await lab.client.request(owner, "GET", "/v1/cloud/support-access");
  expect((listed.json as { data: Json[] }).data.map((row) => row.id)).toEqual([grant.id]);
  expect(await auditOf(owner.vendorId, "support_access.requested")).toHaveLength(1);
});

test("the duration is bound by the setting and the vendor must exist", async () => {
  const owner = await vendorWithData();
  const long = await request(owner.vendorId, { durationHours: 24 });
  expect([long.response.status, codeOf(long.response)]).toEqual([400, "invalid_request"]);
  const missing = await request("ven_01JB7P9K2AQ3XWZ4Y5V6T7S8ZZ");
  expect(missing.response.status).toBe(404);
});

test("the time starts to run when the owner approves, not when the operator asks", async () => {
  const owner = await vendorWithData();
  const { grant } = await request(owner.vendorId, { durationHours: 2 });
  harness.clock.advance(HOUR_MS);
  const approve = await lab.client.request(owner, "POST", `/v1/cloud/support-access/${grant.id}/approve`);
  const body = approve.json as Json;
  expect(body.state).toBe("active");
  expect(body.expiresAt).toBe(new Date(harness.clock.now().getTime() + 2 * HOUR_MS).toISOString());
  harness.clock.advance(HOUR_MS + HOUR_MS / 2);
  expect((await view(grant.id as string, "products")).status).toBe(200);
  harness.clock.advance(HOUR_MS);
  const ended = await view(grant.id as string, "products");
  expect([ended.status, codeOf(ended)]).toEqual([403, "support_access_inactive"]);
});

test("an approved access reads the data of the vendor and nothing of another vendor", async () => {
  const owner = await vendorWithData();
  const other = await vendorWithData();
  const grantId = await approved(owner);
  const products = (await view(grantId, "products")).json as { data: Json[] };
  expect(products.data).toHaveLength(1);
  const licenses = (await view(grantId, "licenses")).json as { data: Json[] };
  expect(licenses.data).toHaveLength(1);
  const text = JSON.stringify(licenses.data);
  expect(text).not.toContain(other.vendorId);
  expect(text).not.toContain("keyHash");
  const activations = await view(grantId, "activations");
  expect(activations.status).toBe(200);
  expect(JSON.stringify(activations.json)).not.toContain("bundle");
  for (const resource of ["plans", "events", "webhook-deliveries"]) {
    expect((await view(grantId, resource)).status).toBe(200);
  }
});

test("another operator cannot use the access and a non operator cannot ask or read", async () => {
  const owner = await vendorWithData();
  const grantId = await approved(owner);
  const otherOperator = { ...OPERATOR, vendorId: "ven_01JB7P9K2AQ3XWZ4Y5V6T7S8R2" };
  const stolen = await lab.client.request(
    otherOperator,
    "GET",
    `/v1/cloud/operator/support-access/${grantId}/products`,
  );
  expect(stolen.status).toBe(404);
  const asOwner = await lab.client.request(owner, "GET", `/v1/cloud/operator/support-access/${grantId}/products`);
  expect(asOwner.status).toBe(403);
  const asking = await lab.client.request(
    owner,
    "POST",
    `/v1/cloud/operator/vendors/${owner.vendorId}/support-access`,
    {
      reason: "x",
      durationHours: 1,
    },
  );
  expect(asking.status).toBe(403);
});

test("every view is recorded once per hour and resource in the audit of the vendor and of the instance", async () => {
  const owner = await vendorWithData();
  const grantId = await approved(owner);
  await view(grantId, "licenses");
  await view(grantId, "licenses");
  await view(grantId, "products");
  const vendorViews = await auditOf(owner.vendorId, "support_access.viewed");
  expect(vendorViews.map((row) => (row.data as Json).resource).sort()).toEqual(["licenses", "products"]);
  expect(vendorViews.every((row) => row.actorType === "user")).toBe(true);
  const instanceViews = await auditOf(OPERATOR.vendorId, "support_access.viewed");
  expect(instanceViews.filter((row) => (row.data as Json).grantId === grantId)).toHaveLength(2);
  harness.clock.advance(HOUR_MS);
  await view(grantId, "licenses");
  expect(await auditOf(owner.vendorId, "support_access.viewed")).toHaveLength(3);
});

test("any owner revokes and the next request of the operator fails", async () => {
  const owner = await vendorWithData();
  const grantId = await approved(owner);
  expect((await view(grantId, "products")).status).toBe(200);
  const second = await harness.createUser({ vendorId: owner.vendorId, role: "owner" });
  const asSecond = { ...owner, userId: second.userId };
  const revoke = await lab.client.request(asSecond, "DELETE", `/v1/cloud/support-access/${grantId}`);
  expect((revoke.json as Json).state).toBe("revoked");
  const after = await view(grantId, "products");
  expect([after.status, codeOf(after)]).toEqual([403, "support_access_inactive"]);
  const [revoked] = await auditOf(owner.vendorId, "support_access.revoked");
  expect(revoked?.data).toMatchObject({ grantId, by: "owner", wasApproved: true });
  const again = await lab.client.request(owner, "DELETE", `/v1/cloud/support-access/${grantId}`);
  expect([again.status, codeOf(again)]).toEqual([403, "support_access_inactive"]);
});

test("rejecting a pending request and the operator ending an access both close it", async () => {
  const owner = await vendorWithData();
  const { grant } = await request(owner.vendorId);
  const rejected = await lab.client.request(owner, "DELETE", `/v1/cloud/support-access/${grant.id}`);
  expect((rejected.json as Json).state).toBe("rejected");
  const approve = await lab.client.request(owner, "POST", `/v1/cloud/support-access/${grant.id}/approve`);
  expect([approve.status, codeOf(approve)]).toEqual([403, "support_access_inactive"]);
  const grantId = await approved(owner);
  const ended = await lab.client.request(OPERATOR, "DELETE", `/v1/cloud/operator/support-access/${grantId}`);
  expect((ended.json as Json).state).toBe("revoked");
  expect((await view(grantId, "products")).status).toBe(403);
  const [row] = await harness.db.select().from(supportAccessGrants).where(eq(supportAccessGrants.id, grantId));
  expect(row?.revokedAt).not.toBeNull();
});

test("only the owners of the vendor answer the request and see its history", async () => {
  const owner = await vendorWithData();
  const other = await vendorWithData();
  const { grant } = await request(owner.vendorId);
  const admin = { ...owner, role: "admin" as const };
  expect((await lab.client.request(admin, "GET", "/v1/cloud/support-access")).status).toBe(403);
  expect((await lab.client.request(admin, "POST", `/v1/cloud/support-access/${grant.id}/approve`)).status).toBe(403);
  expect((await lab.client.request(other, "POST", `/v1/cloud/support-access/${grant.id}/approve`)).status).toBe(404);
  expect((await lab.client.request(other, "DELETE", `/v1/cloud/support-access/${grant.id}`)).status).toBe(404);
  const mine = await lab.client.request(OPERATOR, "GET", "/v1/cloud/operator/support-access");
  expect((mine.json as { data: Json[] }).data.some((row) => row.id === grant.id)).toBe(true);
});

test("a write through an approved access is refused as read-only and changes nothing; reads keep working", async () => {
  const owner = await vendorWithData();
  const grantId = await approved(owner);
  const unchanged = ["products", "plans", "licenses", "activations", "webhook-deliveries"];
  const before = await Promise.all(unchanged.map(async (resource) => (await view(grantId, resource)).json));
  for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
    for (const resource of ["products", "plans", "licenses", "activations", "events", "webhook-deliveries"]) {
      const body = method === "DELETE" ? undefined : { name: "written by support" };
      const path = `/v1/cloud/operator/support-access/${grantId}/${resource}`;
      const written = await lab.client.request(OPERATOR, method, path, body);
      expect([method, resource, written.status, codeOf(written)]).toEqual([
        method,
        resource,
        403,
        "support_access_read_only",
      ]);
    }
  }
  const after = await Promise.all(
    unchanged.map(async (resource) => {
      const read = await view(grantId, resource);
      expect([resource, read.status]).toEqual([resource, 200]);
      return read.json;
    }),
  );
  expect(after).toEqual(before);
  const [grant] = await harness.db.select().from(supportAccessGrants).where(eq(supportAccessGrants.id, grantId));
  expect(grant?.revokedAt).toBeNull();
  const asOwner = await lab.client.request(owner, "POST", `/v1/cloud/operator/support-access/${grantId}/products`, {
    name: "x",
  });
  expect([asOwner.status, codeOf(asOwner)]).toEqual([403, "forbidden"]);
});

test("an unknown path under an access answers 404 for every write method", async () => {
  const owner = await vendorWithData();
  const grantId = await approved(owner);
  for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
    for (const rest of ["customers", "products/extra", "nothing/here"]) {
      const unknown = await lab.client.request(
        OPERATOR,
        method,
        `/v1/cloud/operator/support-access/${grantId}/${rest}`,
        method === "DELETE" ? undefined : { name: "x" },
      );
      expect([method, rest, unknown.status, codeOf(unknown)]).toEqual([method, rest, 404, "not_found"]);
    }
  }
});

test("a read of an unknown resource under an access answers 400", async () => {
  const owner = await vendorWithData();
  const grantId = await approved(owner);
  const unknown = await view(grantId, "customers");
  expect([unknown.status, codeOf(unknown)]).toEqual([400, "invalid_request"]);
});
