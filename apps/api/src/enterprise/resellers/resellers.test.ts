import { afterEach, expect, test } from "bun:test";
import { resellerIssuers } from "@marquekey/db/enterprise/resellers";
import { events } from "@marquekey/db/events";
import { instanceLicense } from "@marquekey/db/instance";
import { instanceRestores } from "@marquekey/db/instance-backups";
import { licenseDocuments } from "@marquekey/db/licenses";
import { memberships } from "@marquekey/db/members";
import { productModes } from "@marquekey/db/products";
import { resellers } from "@marquekey/db/resellers";
import { subscriptions } from "@marquekey/db/subscriptions";
import { createFixtureContext, fixtureId, seededRandom } from "@marquekey/db/testing/fixtures";
import { makeProductHost } from "@marquekey/db/testing/products.factory";
import { makeResellerIssuer, type ResellerRow } from "@marquekey/db/testing/resellers.factory";
import { makeStripeConnection } from "@marquekey/db/testing/stripe.factory";
import { makeSubscription } from "@marquekey/db/testing/subscriptions.factory";
import { ensureTenantMember } from "@marquekey/db/testing/users.factory";
import { makeWebhook } from "@marquekey/db/testing/webhooks.factory";
import { revocationLists, revokedIssuers } from "@marquekey/db/trust";
import { webhookDeliveries } from "@marquekey/db/webhooks";
import { parseBundle, signInstanceRequest } from "@marquekey/format/sign";
import { addDays, numericDate, SECONDS } from "@marquekey/platform/time";
import { readRevocationList, signIssuerCertificate } from "@marquekey/root-signing";
import { and, desc, eq, isNull } from "drizzle-orm";
import {
  activationFixtures,
  type Instance,
  type Licensed,
  newInstance,
} from "../../activations/testing/activations.fixtures.ts";
import { mailsOf } from "../../emails/testing/emails.fixtures.ts";
import { AUTHZ_MATRIX } from "../../infra/authz.registry.ts";
import type { Deps } from "../../infra/context.ts";
import { ROUTE_MODULES } from "../../infra/routes.registry.ts";
import { FakeStripe } from "../../infra/testing/stripe.fake.ts";
import { type TestPrincipal, useHarness } from "../../infra/testing.ts";
import { markRestored } from "../../instance-backups/instance-backups.restore.ts";
import { type MarquekeyIssuer, startMarquekeyIssuer } from "../../license/license.test-lab.ts";
import { withLicense } from "../../licenses/testing/licenses.fixtures.ts";
import { fanOutPendingEvents } from "../../notification-deliveries/notification-deliveries.fanout.ts";
import { connectionSecretAad } from "../../stripe-connections/stripe-connections.service.ts";
import { rootSigner } from "../../trust/testing/trust.fixtures.ts";
import { checkResellerCertificates } from "./resellers.renewal.ts";

const harness = useHarness("resellers");
const fixtures = activationFixtures(harness);
let resellerSeeds = 0;
let issuers: MarquekeyIssuer[] = [];

afterEach(async () => {
  await Promise.all(issuers.map((issuer) => issuer.close()));
  issuers = [];
  await harness.db.delete(instanceLicense);
});

interface ResellerView {
  id: string;
  status: string;
  vendorAccess: string;
  issuer: { kid: string; status: string; exp: string | null } | null;
}

interface ResellerIssuerView {
  kid: string;
  status: string;
  certificate: string | null;
}

interface Reseller {
  id: string;
  host: string;
  admin: TestPrincipal;
  viewer: TestPrincipal;
  key: TestPrincipal;
}

async function vendor() {
  const setup = await withLicense(harness);
  return { ...setup, root: await rootSigner(harness, setup) };
}

type Vendor = Awaited<ReturnType<typeof vendor>>;

async function createReseller(setup: Vendor, ceiling: Record<string, unknown> = { features: ["*"], limits: {} }) {
  resellerSeeds += 1;
  const created = await harness.request(setup.owner, "POST", "/v1/resellers", {
    productId: setup.scope.productId,
    slug: `partner-${resellerSeeds}`,
    name: `Partner ${resellerSeeds}`,
    topology: "tenant",
    contactEmail: `ops${resellerSeeds}@partner.example`,
    ceiling,
  });
  expect(created.status).toBe(201);
  return created.json as ResellerView;
}

async function reseller(setup: Vendor, options: { host?: boolean } = {}): Promise<Reseller> {
  const view = await createReseller(setup, { features: ["*"], limits: {}, mac: 10 });
  const issued = await harness.request(setup.owner, "POST", `/v1/resellers/${view.id}/issuers`);
  expect(issued.status).toBe(200);
  const ctx = createFixtureContext(harness.sql, {
    seed: `resellers:host:${view.id}`,
    tenant: { ...setup.scope, resellerId: view.id },
  });
  const host = options.host === false ? "" : (await makeProductHost(ctx, { verifiedAt: harness.clock.now() })).host;
  const as = (extra: Partial<TestPrincipal>): TestPrincipal => ({
    vendorId: setup.scope.vendorId,
    mode: "test",
    resellerId: view.id,
    ...extra,
  });
  return {
    id: view.id,
    host,
    admin: as({ credential: "cookie", resellerRole: "reseller_admin" }),
    viewer: as({ credential: "cookie", resellerRole: "reseller_viewer" }),
    key: as({ credential: "api_key" }),
  };
}

async function sell(setup: Vendor, seller: TestPrincipal, term: "perpetual" | "fixed" = "perpetual") {
  resellerSeeds += 1;
  const plan = await harness.request(seller, "POST", "/v1/plans", {
    productId: setup.scope.productId,
    slug: `plan-${resellerSeeds}`,
    name: "Partner plan",
    features: ["reports"],
    limits: {},
    maxActivations: 3,
  });
  const customer = await harness.request(seller, "POST", "/v1/customers", { name: `Customer ${resellerSeeds}` });
  const license = await harness.request(seller, "POST", "/v1/licenses", {
    planId: (plan.json as { id: string }).id,
    customerId: (customer.json as { id: string }).id,
    term,
    ...(term === "fixed" ? { contractEndsAt: addDays(harness.clock.now(), 30).toISOString() } : {}),
  });
  expect([plan.status, customer.status, license.status, license.status < 300 ? "" : license.text]).toEqual([
    201,
    201,
    201,
    "",
  ]);
  return license.json as { license: { id: string; resellerId: string | null }; licenseKey: string };
}

function licensedOf(setup: Vendor, sold: Awaited<ReturnType<typeof sell>>): Licensed {
  return { ...setup, license: { ...setup.license, id: sold.license.id }, licenseKey: sold.licenseKey };
}

async function activateAt(host: string, licensed: Licensed, instance: Instance) {
  const request = await fixtures.activationRequest(licensed, instance);
  return harness.request(null, "POST", `http://${host}/v1/instance/activate`, { request: request.token });
}

async function refreshAt(host: string, licenseId: string, instance: Instance) {
  harness.clock.advance(SECONDS.minute * 1000);
  const headers = await signInstanceRequest({
    method: "POST",
    url: `http://localhost/v1/instance/refresh`,
    body: "{}",
    license: licenseId,
    epoch: 0,
    jwk: instance.key.jwk,
    privateKey: instance.key.signingKey,
    now: fixtures.now(),
  });
  return harness.request(null, "POST", `http://${host}/v1/instance/refresh`, {}, { headers });
}

async function latestKid(licenseId: string) {
  const [row] = await harness.db
    .select({ kid: licenseDocuments.kid })
    .from(licenseDocuments)
    .where(eq(licenseDocuments.licenseId, licenseId))
    .orderBy(desc(licenseDocuments.iat))
    .limit(1);
  return row?.kid ?? null;
}

async function issuerRows(resellerId: string) {
  return harness.db
    .select()
    .from(resellerIssuers)
    .where(eq(resellerIssuers.resellerId, resellerId))
    .orderBy(resellerIssuers.createdAt);
}

test("the vendor creates a tenant reseller and signs its issuer with the root kept on the server", async () => {
  const setup = await vendor();
  const created = await createReseller(setup);
  expect(created).toMatchObject({ status: "pending_certificate", vendorAccess: "aggregate", issuer: null });
  const again = await harness.request(setup.owner, "POST", "/v1/resellers", {
    productId: setup.scope.productId,
    slug: `partner-${resellerSeeds}`,
    name: "Twin",
    topology: "tenant",
    contactEmail: "twin@partner.example",
    ceiling: { features: [], limits: {} },
  });
  expect(again.json).toMatchObject({ code: "reseller_exists", setting: "slug" });
  const unknown = await harness.request(setup.owner, "POST", "/v1/resellers", {
    productId: setup.scope.productId,
    slug: "unknown-feature",
    name: "Unknown",
    topology: "tenant",
    contactEmail: "unknown@partner.example",
    ceiling: { features: ["teleport"], limits: {} },
  });
  expect(unknown.json).toMatchObject({ code: "invalid_terms" });
  const issued = await harness.request(setup.owner, "POST", `/v1/resellers/${created.id}/issuers`);
  expect(issued.status).toBe(200);
  const change = issued.json as { issuer: ResellerIssuerView; request: string | null };
  expect(change.request).toBeNull();
  expect(change.issuer.status).toBe("active");
  const [, payload = ""] = (change.issuer.certificate ?? "").split(".");
  expect(JSON.parse(Buffer.from(payload, "base64url").toString("utf8"))).toMatchObject({
    sub: change.issuer.kid,
    aud: setup.scope.productId,
    mod: "test",
    cap: ["license.issue", "report.sign"],
  });
  const view = (await harness.request(setup.owner, "GET", `/v1/resellers/${created.id}`)).json as ResellerView;
  expect(view).toMatchObject({ status: "active", issuer: { kid: change.issuer.kid, status: "active" } });
  const actions = await harness.db
    .select({ action: events.action })
    .from(events)
    .where(eq(events.resellerId, created.id));
  expect(actions.map((row) => row.action).sort()).toEqual(["reseller.created", "reseller.issuer_installed"]);
});

test("in chain mode the reseller waits for the certificate signed in the root app", async () => {
  const setup = await vendor();
  await harness.db
    .update(productModes)
    .set({ trustMode: "chain" })
    .where(and(eq(productModes.productId, setup.scope.productId), eq(productModes.mode, "test")));
  const created = await createReseller(setup);
  const issued = await harness.request(setup.owner, "POST", `/v1/resellers/${created.id}/issuers`);
  const change = issued.json as { issuer: ResellerIssuerView; request: string };
  expect(change.issuer.status).toBe("pending");
  expect(typeof change.request).toBe("string");
  expect(((await harness.request(setup.owner, "GET", `/v1/resellers/${created.id}`)).json as ResellerView).status).toBe(
    "pending_certificate",
  );
  const now = numericDate(harness.clock.now());
  const signed = await signIssuerCertificate(setup.root, {
    product: setup.scope.productId,
    request: change.request,
    policy: { cap: ["license.issue", "report.sign"], features: ["*"], limits: {}, mdl: 30 * SECONDS.day, mac: 10 },
    now,
    lifetimeSeconds: 365 * SECONDS.day,
    graceSeconds: 0,
    newSub: () => change.issuer.kid,
  });
  const wrong = await harness.request(
    setup.owner,
    "POST",
    `/v1/resellers/${created.id}/issuers/${change.issuer.kid}/certificate`,
    { certificate: `${signed.token.slice(0, -4)}AAAA` },
  );
  expect(wrong.json).toMatchObject({ code: "invalid_certificate" });
  const installed = await harness.request(
    setup.owner,
    "POST",
    `/v1/resellers/${created.id}/issuers/${change.issuer.kid}/certificate`,
    { certificate: signed.token },
  );
  expect(installed.status).toBe(200);
  expect(installed.json).toMatchObject({ kid: change.issuer.kid, status: "active" });
  expect(((await harness.request(setup.owner, "GET", `/v1/resellers/${created.id}`)).json as ResellerView).status).toBe(
    "active",
  );
});

test("users and API keys of two resellers only see their own data, and the vendor only with full access", async () => {
  const setup = await vendor();
  const first = await reseller(setup);
  const second = await reseller(setup);
  const sold = await sell(setup, first.admin);
  expect(sold.license.resellerId).toBe(first.id);
  const byKey = await sell(setup, first.key);
  for (const outsider of [second.admin, second.key, second.viewer]) {
    expect((await harness.request(outsider, "GET", `/v1/licenses/${sold.license.id}`)).status).toBe(404);
    const listed = await harness.request(outsider, "GET", "/v1/licenses");
    expect(listed.text).not.toContain(sold.license.id);
    expect((await harness.request(outsider, "GET", `/v1/resellers/${first.id}`)).status).toBe(404);
    const revoke = await harness.request(outsider, "POST", `/v1/licenses/${sold.license.id}/revoke`);
    expect(revoke.status).toBeGreaterThanOrEqual(403);
  }
  for (const insider of [first.admin, first.key, first.viewer]) {
    expect((await harness.request(insider, "GET", `/v1/licenses/${byKey.license.id}`)).status).toBe(200);
    const own = (await harness.request(insider, "GET", "/v1/resellers")).json as { data: ResellerView[] };
    expect(own.data.map((row) => row.id)).toEqual([first.id]);
    expect((await harness.request(insider, "GET", "/v1/products")).json).toMatchObject({ code: "forbidden" });
    expect((await harness.request(insider, "GET", `/v1/products/${setup.scope.productId}`)).status).toBe(403);
    expect((await harness.request(insider, "POST", `/v1/resellers/${first.id}/suspend`)).status).toBe(403);
  }
  expect((await harness.request(first.viewer, "POST", "/v1/customers", { name: "Nope" })).status).toBe(403);
  expect((await harness.request(first.admin, "GET", `/v1/licenses/${setup.license.id}`)).status).toBe(404);
  expect((await harness.request(setup.owner, "GET", `/v1/licenses/${sold.license.id}`)).status).toBe(404);
  const vendorList = await harness.request(setup.owner, "GET", "/v1/licenses");
  expect(vendorList.text).not.toContain(sold.license.id);
  expect(vendorList.text).toContain(setup.license.id);
  const vendorEvents = await harness.request(setup.owner, "GET", `/v1/events?licenseId=${sold.license.id}`);
  expect((vendorEvents.json as { data: unknown[] }).data).toEqual([]);
  const ownEvents = await harness.request(first.admin, "GET", `/v1/events?licenseId=${sold.license.id}`);
  expect((ownEvents.json as { data: { action: string }[] }).data.map((row) => row.action)).toContain("license.created");

  const vendorSets = await harness.request(setup.owner, "PATCH", `/v1/resellers/${first.id}`, { vendorAccess: "full" });
  expect(vendorSets.json).toMatchObject({ code: "forbidden" });
  const resellerRenames = await harness.request(first.admin, "PATCH", `/v1/resellers/${first.id}`, { name: "Mine" });
  expect(resellerRenames.json).toMatchObject({ code: "forbidden" });
  expect(
    (await harness.request(first.viewer, "PATCH", `/v1/resellers/${first.id}`, { vendorAccess: "full" })).status,
  ).toBe(403);
  const opened = await harness.request(first.admin, "PATCH", `/v1/resellers/${first.id}`, { vendorAccess: "full" });
  expect(opened.json).toMatchObject({ vendorAccess: "full" });
  const seen = await harness.request(setup.owner, "GET", `/v1/licenses/${sold.license.id}`);
  expect(seen.json).toMatchObject({ id: sold.license.id, resellerId: first.id, issuerKid: null });
  expect((await harness.request(setup.owner, "GET", "/v1/licenses")).text).toContain(sold.license.id);
  const seenEvents = await harness.request(setup.owner, "GET", `/v1/events?licenseId=${sold.license.id}`);
  expect((seenEvents.json as { data: unknown[] }).data.length).toBeGreaterThan(0);
  expect((await harness.request(setup.owner, "POST", `/v1/licenses/${sold.license.id}/suspend`)).status).toBe(404);
  expect((await harness.request(second.admin, "GET", `/v1/licenses/${sold.license.id}`)).status).toBe(404);
});

test("a member of a reseller cannot join the vendor by an invitation of the vendor", async () => {
  const setup = await vendor();
  const first = await reseller(setup);
  const outsider = await harness.createUser({ vendorId: `ven_${"2".repeat(26)}`, role: "viewer" });
  const added = await harness.request(first.admin, "POST", `/v1/resellers/${first.id}/members`, {
    email: outsider.email,
    role: "reseller_sales",
  });
  expect(added.status).toBe(201);
  const invited = await harness.request(setup.owner, "POST", "/v1/invitations", {
    email: outsider.email,
    role: "developer",
  });
  expect(invited.status).toBe(201);
  const mail = (await mailsOf(harness, setup.scope.vendorId)).find((item) => item.to === outsider.email);
  const token = /token=(mk_inv_[A-Za-z0-9_-]+)/.exec(mail?.text ?? "")?.[1] ?? "";
  const accepted = await harness.request(
    { vendorId: setup.scope.vendorId, mode: "test", resellerId: null, userId: outsider.userId },
    "POST",
    "/v1/invitations/accept",
    { token },
  );
  expect([accepted.status, (accepted.json as { code: string }).code]).toEqual([409, "reseller_member_taken"]);
  const joined = await harness.db
    .select()
    .from(memberships)
    .where(and(eq(memberships.vendorId, setup.scope.vendorId), eq(memberships.userId, outsider.userId)));
  expect(joined).toEqual([]);
});

test("an admin of a reseller manages its members, never a member of the vendor or of another reseller", async () => {
  const setup = await vendor();
  const first = await reseller(setup);
  const second = await reseller(setup);
  const person = await harness.createUser({ vendorId: `${setup.scope.vendorId}`, role: "viewer" });
  const vendorMember = await harness.request(first.admin, "POST", `/v1/resellers/${first.id}/members`, {
    email: person.email,
    role: "reseller_sales",
  });
  expect(vendorMember.json).toMatchObject({ code: "reseller_member_taken" });
  const outsider = await harness.createUser({ vendorId: `ven_${"0".repeat(26)}`, role: "viewer" });
  const added = await harness.request(first.admin, "POST", `/v1/resellers/${first.id}/members`, {
    email: outsider.email,
    role: "reseller_sales",
  });
  expect(added.status).toBe(201);
  expect(added.json).toMatchObject({ userId: outsider.userId, role: "reseller_sales" });
  const twice = await harness.request(second.admin, "POST", `/v1/resellers/${second.id}/members`, {
    email: outsider.email,
    role: "reseller_viewer",
  });
  expect(twice.json).toMatchObject({ code: "reseller_member_taken" });
  const crossed = await harness.request(first.admin, "POST", `/v1/resellers/${second.id}/members`, {
    email: outsider.email,
    role: "reseller_viewer",
  });
  expect(crossed.status).toBe(404);
  expect((await harness.request(first.viewer, "GET", `/v1/resellers/${first.id}/members`)).status).toBe(200);
  const listed = (await harness.request(setup.owner, "GET", `/v1/resellers/${first.id}/members`)).json as {
    data: { userId: string }[];
  };
  expect(listed.data.map((row) => row.userId)).toContain(outsider.userId);
  const removed = await harness.request(first.admin, "DELETE", `/v1/resellers/${first.id}/members/${outsider.userId}`);
  expect(removed.status).toBe(200);
  const gone = (await harness.request(setup.owner, "GET", `/v1/resellers/${first.id}/members`)).json as {
    data: { userId: string }[];
  };
  expect(gone.data.map((row) => row.userId)).not.toContain(outsider.userId);
});

test("a reseller issues no license before its host is verified, while suspended or ended", async () => {
  const setup = await vendor();
  const hostless = await reseller(setup, { host: false });
  const plan = await harness.request(hostless.admin, "POST", "/v1/plans", {
    productId: setup.scope.productId,
    slug: "hostless",
    name: "Hostless",
    features: ["reports"],
    limits: {},
    maxActivations: 1,
  });
  const customer = await harness.request(hostless.admin, "POST", "/v1/customers", { name: "Waiting" });
  const license = await harness.request(hostless.admin, "POST", "/v1/licenses", {
    planId: (plan.json as { id: string }).id,
    customerId: (customer.json as { id: string }).id,
    term: "perpetual",
  });
  expect(license.json).toMatchObject({ code: "reseller_host_missing" });
  const pending = await createReseller(setup);
  await harness.db.update(resellers).set({ status: "pending_certificate" }).where(eq(resellers.id, pending.id));
  const active = await reseller(setup);
  await sell(setup, active.admin);
  expect((await harness.request(setup.owner, "POST", `/v1/resellers/${active.id}/resume`)).json).toMatchObject({
    code: "invalid_transition",
  });
  expect((await harness.request(setup.owner, "POST", `/v1/resellers/${active.id}/suspend`)).json).toMatchObject({
    status: "suspended",
  });
  const refused = await harness.request(active.admin, "POST", "/v1/customers", { name: "Still allowed" });
  expect(refused.status).toBe(201);
  const blocked = await harness.request(active.admin, "POST", "/v1/licenses", {
    planId: (plan.json as { id: string }).id,
    customerId: (refused.json as { id: string }).id,
    term: "perpetual",
  });
  expect(blocked.json).toMatchObject({ code: "reseller_inactive" });
});

test("suspending and ending a reseller never cut refresh nor a new activation inside a perpetual license", async () => {
  const setup = await vendor();
  const partner = await reseller(setup);
  const sold = await sell(setup, partner.admin);
  const licensed = licensedOf(setup, sold);
  const instance = await newInstance();
  expect((await activateAt(partner.host, licensed, instance)).status).toBe(201);
  expect(await latestKid(sold.license.id)).toMatch(/^rsli_/);
  for (const transition of ["suspend", "end"] as const) {
    const changed = await harness.request(setup.owner, "POST", `/v1/resellers/${partner.id}/${transition}`);
    expect(changed.status).toBe(200);
    expect((await refreshAt(partner.host, sold.license.id, instance)).status).toBe(200);
    expect((await activateAt(partner.host, licensed, await newInstance())).status).toBe(201);
  }
  expect((await harness.request(setup.owner, "POST", `/v1/resellers/${partner.id}/resume`)).json).toMatchObject({
    code: "invalid_transition",
  });
});

test("a reseller license answers wrong_host through the host of the vendor or of another reseller", async () => {
  const setup = await vendor();
  const partner = await reseller(setup);
  const other = await reseller(setup);
  const sold = await sell(setup, partner.admin);
  const licensed = licensedOf(setup, sold);
  const instance = await newInstance();
  for (const host of ["localhost", other.host]) {
    const response = await activateAt(host, licensed, instance);
    expect(response.json).toMatchObject({ code: "wrong_host" });
  }
  expect((await activateAt(partner.host, licensed, instance)).status).toBe(201);
  expect((await refreshAt("localhost", sold.license.id, instance)).json).toMatchObject({ code: "wrong_host" });
  expect((await refreshAt(other.host, sold.license.id, instance)).json).toMatchObject({ code: "wrong_host" });
});

test("license events and the license of a reseller carry its id and the kid that signed the document", async () => {
  const setup = await vendor();
  const partner = await reseller(setup);
  const sold = await sell(setup, partner.admin);
  const instance = await newInstance();
  expect((await activateAt(partner.host, licensedOf(setup, sold), instance)).status).toBe(201);
  const kid = await latestKid(sold.license.id);
  const detail = await harness.request(partner.admin, "GET", `/v1/licenses/${sold.license.id}`);
  expect(detail.json).toMatchObject({ resellerId: partner.id, issuerKid: kid });
  await harness.request(partner.admin, "POST", `/v1/licenses/${sold.license.id}/suspend`);
  const [suspended] = await harness.db
    .select({ data: events.data, resellerId: events.resellerId })
    .from(events)
    .where(and(eq(events.licenseId, sold.license.id), eq(events.action, "license.suspended")));
  expect(suspended).toMatchObject({ resellerId: partner.id, data: { resellerId: partner.id, issuerKid: kid } });
  const vendorDetail = await harness.request(setup.owner, "GET", `/v1/licenses/${setup.license.id}`);
  expect(vendorDetail.json).toMatchObject({ resellerId: null, issuerKid: null });
});

test("a webhook of a reseller gets only its events and a webhook of the vendor never gets them", async () => {
  const setup = await vendor();
  const partner = await reseller(setup);
  const ctx = createFixtureContext(harness.sql, { seed: `resellers:hooks:${partner.id}`, tenant: setup.scope });
  const vendorHook = (await makeWebhook(ctx)).id;
  const partnerHook = (await makeWebhook({ ...ctx, tenant: { ...ctx.tenant, resellerId: partner.id } })).id;
  const sold = await sell(setup, partner.admin);
  const vendorPlan = await harness.request(setup.owner, "POST", "/v1/licenses", {
    planId: setup.plan.id,
    customerId: setup.license.customerId,
    term: "perpetual",
  });
  expect(vendorPlan.status).toBe(201);
  const vendorLicense = (vendorPlan.json as { license: { id: string } }).license.id;
  const deliveredTo = async (licenseId: string) => {
    const rows = await harness.db
      .select({ webhookId: webhookDeliveries.webhookId })
      .from(webhookDeliveries)
      .innerJoin(events, and(eq(events.id, webhookDeliveries.eventId), eq(events.at, webhookDeliveries.eventAt)))
      .where(eq(events.licenseId, licenseId));
    return rows.map((row) => row.webhookId);
  };
  expect(await deliveredTo(sold.license.id)).toEqual([partnerHook]);
  expect(await deliveredTo(vendorLicense)).toEqual([vendorHook]);
  const partnerHooks = await harness.request(partner.admin, "GET", "/v1/webhooks");
  expect(partnerHooks.text).not.toContain(vendorHook);
  const vendorHooks = await harness.request(setup.owner, "GET", "/v1/webhooks");
  expect(vendorHooks.text).not.toContain(partnerHook);
});

test("ending a reseller cancels its subscriptions at period end and leaves those of the vendor", async () => {
  const setup = await vendor();
  const partner = await reseller(setup);
  const stripe = new FakeStripe();
  harness.deps.stripe = stripe;
  const ctx = createFixtureContext(harness.sql, { seed: "resellers:stripe", tenant: setup.scope });
  const connectionId = fixtureId(ctx.random, "stc_");
  const connection = await makeStripeConnection(ctx, {
    id: connectionId,
    secretEnc: await harness.deps.secrets.seal(
      harness.db,
      { vendorId: setup.scope.vendorId },
      `rk_test_Reseller${"r".repeat(24)}`,
      connectionSecretAad({ vendorId: setup.scope.vendorId, mode: "test", id: connectionId }, "key"),
    ),
  });
  const sold = await sell(setup, partner.admin, "fixed");
  const theirs = await makeSubscription(ctx, {
    resellerId: partner.id,
    license: { id: sold.license.id } as never,
    connection,
    currentPeriodStart: harness.clock.now(),
    currentPeriodEnd: addDays(harness.clock.now(), 30),
  });
  const ours = await makeSubscription(ctx, {
    license: setup.license,
    connection,
    currentPeriodStart: harness.clock.now(),
    currentPeriodEnd: addDays(harness.clock.now(), 30),
  });
  const ended = await harness.request(setup.owner, "POST", `/v1/resellers/${partner.id}/end`);
  expect(ended.json).toMatchObject({ status: "ended" });
  expect(stripe.subscriptionUpdates.map((update) => [update.id, update.params])).toEqual([
    [theirs.stripeSubscriptionId, { cancel_at_period_end: true }],
  ]);
  const rows = await harness.db.select().from(subscriptions).where(eq(subscriptions.vendorId, setup.scope.vendorId));
  const flags = new Map(rows.map((row) => [row.id, row.cancelAtPeriodEnd]));
  expect([flags.get(theirs.id), flags.get(ours.id)]).toEqual([true, false]);
  const requested = await harness.db
    .select()
    .from(events)
    .where(and(eq(events.vendorId, setup.scope.vendorId), eq(events.action, "subscription.cancel_requested")));
  expect(requested.map((event) => event.resellerId)).toEqual([partner.id]);
});

test("an ended reseller keeps renewing its certificate while a perpetual license lives, then stops", async () => {
  const setup = await vendor();
  const partner = await reseller(setup);
  const sold = await sell(setup, partner.admin);
  const instance = await newInstance();
  expect((await activateAt(partner.host, licensedOf(setup, sold), instance)).status).toBe(201);
  await harness.request(setup.owner, "POST", `/v1/resellers/${partner.id}/end`);
  const [before] = await issuerRows(partner.id);
  harness.clock.set(addDays(before?.exp ?? harness.clock.now(), -10));
  await checkResellerCertificates(harness.deps);
  const [after] = await issuerRows(partner.id);
  expect(after?.kid).toBe(before?.kid);
  expect((after?.exp ?? new Date(0)) > (before?.exp ?? new Date(0))).toBe(true);
  harness.clock.set(addDays(before?.exp ?? harness.clock.now(), 1));
  expect((await refreshAt(partner.host, sold.license.id, instance)).status).toBe(200);
  await harness.request(partner.admin, "POST", `/v1/licenses/${sold.license.id}/revoke`);
  harness.clock.set(addDays(after?.exp ?? harness.clock.now(), -10));
  await checkResellerCertificates(harness.deps);
  const [last] = await issuerRows(partner.id);
  expect(last?.exp).toEqual(after?.exp ?? null);
});

test("in chain mode a reseller certificate near its end is a warning, once", async () => {
  const setup = await vendor();
  const partner = await reseller(setup);
  await harness.db
    .update(productModes)
    .set({ trustMode: "chain" })
    .where(and(eq(productModes.productId, setup.scope.productId), eq(productModes.mode, "test")));
  const [issuer] = await issuerRows(partner.id);
  harness.clock.set(addDays(issuer?.exp ?? harness.clock.now(), -5));
  await checkResellerCertificates(harness.deps);
  await checkResellerCertificates(harness.deps);
  const warned = await harness.db
    .select()
    .from(events)
    .where(and(eq(events.resellerId, partner.id), eq(events.action, "reseller.certificate_expiring")));
  expect(warned).toHaveLength(1);
  const [same] = await issuerRows(partner.id);
  expect(same?.exp).toEqual(issuer?.exp ?? null);
});

type Inbox = { data: { type: string; title: string; text: string; path: string | null }[] };

async function expiringIn(principal: TestPrincipal) {
  const answer = await harness.request(principal, "GET", "/v1/notifications");
  expect([answer.status, answer.status === 200 ? "" : answer.text]).toEqual([200, ""]);
  return (answer.json as Inbox).data.filter((item) => item.type === "certificate.expiring");
}

async function nameOf(resellerId: string) {
  const [row] = await harness.db.select({ name: resellers.name }).from(resellers).where(eq(resellers.id, resellerId));
  return row?.name ?? "";
}

function useChain(setup: Vendor) {
  return harness.db
    .update(productModes)
    .set({ trustMode: "chain" })
    .where(and(eq(productModes.productId, setup.scope.productId), eq(productModes.mode, "test")));
}

test("in chain mode the owner and the reseller are told the reseller certificate expires, with the licenses at risk", async () => {
  const setup = await vendor();
  const partner = await reseller(setup);
  await sell(setup, partner.admin);
  await useChain(setup);
  const [issuer] = await issuerRows(partner.id);
  harness.clock.set(addDays(issuer?.exp ?? harness.clock.now(), -5));
  await checkResellerCertificates(harness.deps);
  await checkResellerCertificates(harness.deps);
  await fanOutPendingEvents(harness.deps);
  const name = await nameOf(partner.id);
  const owner = await expiringIn(setup.owner);
  expect(owner).toHaveLength(1);
  expect(owner[0]?.title).toBe(`The certificate of reseller ${name} expires in 5 days`);
  expect(owner[0]?.text).toContain(`lets ${name} issue licenses`);
  expect(owner[0]?.text).toContain("1 license stops working if it is not renewed.");
  expect(owner[0]?.text).toContain("Sign its renewal in the root app and install it on the reseller.");
  expect(owner[0]?.path).toBe("/sales/resellers");
  const own = await expiringIn(partner.admin);
  expect(own).toHaveLength(1);
  expect(own[0]?.text).toContain("1 license stops working if it is not renewed.");
  expect(own[0]?.text).toContain("Only your vendor can renew it");
  expect(own[0]?.text).not.toContain(name);
  expect(await expiringIn(partner.viewer)).toEqual([]);
});

test("in simple mode with signing paused the owner is told to review the restore, and the certificate renews after it", async () => {
  const setup = await vendor();
  const partner = await reseller(setup);
  expect(await expiringIn(partner.admin)).toEqual([]);
  const [issuer] = await issuerRows(partner.id);
  harness.clock.set(addDays(issuer?.exp ?? harness.clock.now(), -5));
  await markRestored(harness.deps, { backupId: "bkp_reseller", createdAt: harness.clock.now().toISOString() });
  try {
    await checkResellerCertificates(harness.deps);
    await fanOutPendingEvents(harness.deps);
    const owner = await expiringIn(setup.owner);
    expect(owner).toHaveLength(1);
    expect(owner[0]?.text).toContain("No license depends on it yet.");
    expect(owner[0]?.text).toContain("Signing is paused after a restore");
    expect(await expiringIn(partner.admin)).toHaveLength(1);
    const [same] = await issuerRows(partner.id);
    expect(same?.exp).toEqual(issuer?.exp ?? null);
  } finally {
    await harness.db.delete(instanceRestores).where(isNull(instanceRestores.trustReviewedAt));
  }
  await checkResellerCertificates(harness.deps);
  const [renewed] = await issuerRows(partner.id);
  expect((renewed?.exp ?? new Date(0)) > (issuer?.exp ?? new Date(0))).toBe(true);
});

test("revoking a pending issuer of a reseller answers 409 and leaves the key and the list untouched", async () => {
  const setup = await vendor();
  const partner = await reseller(setup);
  const kid = fixtureId(seededRandom(`pending-issuer:${partner.id}`), "rsli_");
  await makeResellerIssuer(
    createFixtureContext(harness.sql, {
      tenant: { vendorId: setup.scope.vendorId, productId: setup.scope.productId, mode: "test", resellerId: null },
    }),
    { reseller: { id: partner.id } as ResellerRow, kid },
  );
  const lists = () =>
    harness.db.select().from(revocationLists).where(eq(revocationLists.productId, setup.scope.productId));
  const before = await lists();
  const revoked = await harness.request(setup.owner, "POST", `/v1/resellers/${partner.id}/issuers/${kid}/revoke`);
  expect(revoked.status).toBe(409);
  expect(revoked.json).toMatchObject({ code: "certificate_missing" });
  const row = (await issuerRows(partner.id)).find((candidate) => candidate.kid === kid);
  expect(row?.status).toBe("pending");
  expect(await harness.db.select().from(revokedIssuers).where(eq(revokedIssuers.kid, kid))).toEqual([]);
  expect(await lists()).toHaveLength(before.length);
});

test("revoking the issuer of a tenant reseller certifies a new one first and online instances never expire", async () => {
  const setup = await vendor();
  const partner = await reseller(setup);
  const sold = await sell(setup, partner.admin);
  const instance = await newInstance();
  expect((await activateAt(partner.host, licensedOf(setup, sold), instance)).status).toBe(201);
  const [old] = await issuerRows(partner.id);
  const revoked = await harness.request(setup.owner, "POST", `/v1/resellers/${partner.id}/issuers/${old?.kid}/revoke`);
  expect(revoked.status).toBe(200);
  const outcome = revoked.json as { revokedKid: string; activeKid: string; seq: number };
  expect(outcome.revokedKid).toBe(old?.kid ?? "");
  expect(outcome.activeKid).toMatch(/^rsli_/);
  expect(outcome.activeKid).not.toBe(old?.kid);
  const rows = await issuerRows(partner.id);
  expect(rows.map((row) => `${row.kid === old?.kid}:${row.status}`).sort()).toEqual(["false:active", "true:revoked"]);
  const [listed] = await harness.db
    .select()
    .from(revokedIssuers)
    .where(eq(revokedIssuers.kid, old?.kid ?? ""));
  expect(listed).toBeDefined();
  const [list] = await harness.db
    .select()
    .from(revocationLists)
    .where(eq(revocationLists.productId, setup.scope.productId))
    .orderBy(desc(revocationLists.seq))
    .limit(1);
  const read = await readRevocationList(list?.token ?? "", {
    product: setup.scope.productId,
    mode: "test",
    publicKey: setup.publicKey,
  });
  expect(read.revoked.map((entry) => entry.kid)).toContain(old?.kid ?? "");
  const refreshed = await refreshAt(partner.host, sold.license.id, instance);
  expect(refreshed.status).toBe(200);
  const bundle = (refreshed.json as { bundle?: string }).bundle ?? "";
  const certificate = parseBundle(bundle, "license+jwt").certificate;
  const [, payload = ""] = certificate.split(".");
  expect(JSON.parse(Buffer.from(payload, "base64url").toString("utf8"))).toMatchObject({ sub: outcome.activeKid });
  expect(await latestKid(sold.license.id)).toBe(outcome.activeKid);
});

test("without resellers.issuers the lists stay, revoking stays, and creating answers feature_not_licensed", async () => {
  const setup = await vendor();
  const partner = await reseller(setup);
  const sold = await sell(setup, partner.admin);
  const instance = await newInstance();
  expect((await activateAt(partner.host, licensedOf(setup, sold), instance)).status).toBe(201);
  const issuer = await startMarquekeyIssuer(harness.clock.now);
  issuers.push(issuer);
  const deps: Deps = { ...harness.deps, marquekeyPublicKeys: [issuer.publicKey] };
  const app = harness.withRoutes(ROUTE_MODULES, AUTHZ_MATRIX, deps);
  const before = await harness.db.select({ id: resellers.id }).from(resellers);
  const created = await app.request(setup.owner, "POST", "/v1/resellers", {
    productId: setup.scope.productId,
    slug: "locked",
    name: "Locked",
    topology: "tenant",
    contactEmail: "locked@partner.example",
    ceiling: { features: [], limits: {} },
  });
  expect(created.json).toMatchObject({ code: "feature_not_licensed", capability: "resellers.issuers" });
  const newIssuer = await app.request(setup.owner, "POST", `/v1/resellers/${partner.id}/issuers`);
  expect(newIssuer.json).toMatchObject({ code: "feature_not_licensed" });
  expect((await app.request(setup.owner, "GET", "/v1/resellers")).status).toBe(200);
  expect((await app.request(partner.admin, "GET", `/v1/resellers/${partner.id}`)).status).toBe(200);
  const [current] = await issuerRows(partner.id);
  const revoked = await app.request(setup.owner, "POST", `/v1/resellers/${partner.id}/issuers/${current?.kid}/revoke`);
  expect(revoked.status).toBe(200);
  expect((await refreshAt(partner.host, sold.license.id, instance)).status).toBe(200);
  expect(await harness.db.select({ id: resellers.id }).from(resellers)).toHaveLength(before.length);
});

test("an owner of the vendor can be told apart from a reseller admin sharing its role name", async () => {
  const setup = await vendor();
  const partner = await reseller(setup);
  await ensureTenantMember(harness.sql, { vendorId: setup.scope.vendorId, role: "admin" });
  const admin: TestPrincipal = { vendorId: setup.scope.vendorId, mode: "test", resellerId: null, role: "admin" };
  expect((await harness.request(admin, "GET", `/v1/resellers/${partner.id}`)).status).toBe(200);
  expect((await harness.request(admin, "POST", `/v1/resellers/${partner.id}/suspend`)).status).toBe(403);
  expect((await harness.request(partner.admin, "POST", `/v1/resellers/${partner.id}/issuers`)).status).toBe(403);
});
