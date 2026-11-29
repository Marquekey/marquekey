import { expect, test } from "bun:test";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { activations } from "@marquekey/db/activations";
import { productFeatures } from "@marquekey/db/catalog";
import { dataImports } from "@marquekey/db/cloud-data";
import { contacts, customers } from "@marquekey/db/customers";
import { events } from "@marquekey/db/events";
import { licenseKeys, licenses } from "@marquekey/db/licenses";
import { plans } from "@marquekey/db/plans";
import { products } from "@marquekey/db/products";
import { createFixtureContext } from "@marquekey/db/testing/fixtures";
import { makePlan } from "@marquekey/db/testing/plans.factory";
import { makeProductFeature } from "@marquekey/db/testing/products.factory";
import { hashLicenseKey } from "@marquekey/platform/secrets";
import { eq } from "drizzle-orm";
import { activationFixtures, type Licensed, newInstance } from "../activations/testing/activations.fixtures.ts";
import { AUTHZ_MATRIX } from "../infra/authz.registry.ts";
import type { Deps } from "../infra/context.ts";
import { ROUTE_MODULES } from "../infra/routes.registry.ts";
import { type TestPrincipal, useHarness } from "../infra/testing.ts";
import { withRoot } from "../trust/testing/trust.fixtures.ts";
import { snapshotKey } from "./cloud-data.service.ts";

const harness = useHarness("cloud_data_flat");
const fixtures = activationFixtures(harness);
const TOKEN = "kg-token-must-never-come-back-0123456789";
const PLAIN_KEYS = ["LEGACY-AAAA-1111-BBBB", "LEGACY-CCCC-2222-DDDD", "KEYGEN-EEEE-3333-FFFF", "KEYGEN-GGGG-4444-HHHH"];

async function setup() {
  const root = await withRoot(harness);
  const ctx = createFixtureContext(harness.sql, { seed: `flat:${root.scope.productId}`, tenant: root.scope });
  await makeProductFeature(ctx, { key: "reports" });
  await makePlan(ctx, { slug: "pro", name: "Pro", maxActivations: 3 });
  await harness.preparePrincipal(root.owner);
  const [product] = await harness.db.select().from(products).where(eq(products.id, root.scope.productId));
  return { ...root, ctx, slug: product?.slug ?? "" };
}

async function upload(
  owner: TestPrincipal,
  fields: Record<string, string>,
  file?: { name: string; content: string },
  app = harness.app,
) {
  const form = new FormData();
  for (const [name, value] of Object.entries(fields)) {
    form.set(name, value);
  }
  if (file) {
    form.set("file", new File([file.content], file.name));
  }
  const response = await app.request("http://localhost/v1/cloud/imports", {
    method: "POST",
    headers: await harness.credentialHeaders(owner),
    body: form,
  });
  return { status: response.status, text: await response.text() };
}

interface Body {
  id: string;
  code: string;
  report: { tables: Record<string, unknown>; blockers: Record<string, unknown>[]; warnings?: Record<string, number> };
}

const json = (text: string) => JSON.parse(text) as Body;

async function everythingStored(): Promise<string> {
  const rows = await harness.sql`select row_to_json(t)::text as doc from (
    select report::text as a, mapping::text as b from data_imports
    union all select data::text, action from events
    union all select key_hash, key_prefix from license_keys) t`;
  return rows.map((row) => String(row.doc)).join("\n");
}

async function activate(scope: { productId: string }, licenseKey: string) {
  const instance = await newInstance();
  const request = await fixtures.activationRequest({ scope, licenseKey } as unknown as Licensed, instance);
  return harness.request(null, "POST", "/v1/instance/activate", { request: request.token }, { ip: "198.18.9.9" });
}

const CSV = [
  "customer_name,customer_ref,contact_emails,plan,expires_at,status,max_activations,features_add,license_key",
  `Acme Inc,acme,"ops@acme.example;cto@acme.example",pro,2099-12-31,active,5,reports,${PLAIN_KEYS[0]}`,
  `Acme Inc,acme,,pro,,suspended,,,${PLAIN_KEYS[1]}`,
  "Globex,,billing@globex.example,pro,,active,,,",
  "",
].join("\n");

test("the CSV template downloads and the CSV imports in two steps; its key activates and is never stored in clear", async () => {
  const { owner, scope } = await setup();
  const template = await harness.app.request("http://localhost/v1/cloud/import-templates/csv", {
    headers: await harness.credentialHeaders(owner),
  });
  expect(template.status).toBe(200);
  expect((await template.text()).split("\n")[0]).toStartWith("customer_name,customer_ref");

  const created = await upload(owner, { source: "csv", productId: scope.productId }, { name: "l.csv", content: CSV });
  expect(created.status).toBe(201);
  const body = json(created.text);
  expect(body).toMatchObject({ source: "csv", status: "ready", scope: "test" });
  expect(body.report.tables.licenses).toEqual({ rows: 3, skipped: 0 });
  expect(body.report.tables.customers).toEqual({ rows: 2, skipped: 0 });
  expect(await harness.db.select().from(licenses).where(eq(licenses.vendorId, owner.vendorId))).toHaveLength(0);
  const snapshot = await readFile(join(harness.deps.exports.directory, snapshotKey(owner.vendorId, body.id)), "utf8");
  for (const clear of ["ops@acme.example", "Acme Inc", hashLicenseKey(PLAIN_KEYS[0] as string)]) {
    expect(snapshot).not.toContain(clear);
  }

  const applied = await harness.request(owner, "POST", `/v1/cloud/imports/${body.id}/apply`, {});
  expect(applied.status).toBe(200);
  expect(applied.json).toMatchObject({ status: "applied" });
  const rows = await harness.db.select().from(licenses).where(eq(licenses.vendorId, owner.vendorId));
  expect(rows).toHaveLength(3);
  expect(rows.filter((row) => row.status === "suspended")).toHaveLength(1);
  expect(rows.filter((row) => row.term === "perpetual")).toHaveLength(2);
  const keys = await harness.db.select().from(licenseKeys).where(eq(licenseKeys.vendorId, owner.vendorId));
  expect(keys).toHaveLength(2);
  expect(keys.every((key) => key.keyPrefix === "")).toBe(true);
  expect(keys.map((key) => key.keyHash)).toContain(hashLicenseKey(PLAIN_KEYS[0] as string));
  expect(await harness.db.select().from(contacts).where(eq(contacts.vendorId, owner.vendorId))).toHaveLength(3);

  const stored = await everythingStored();
  for (const key of PLAIN_KEYS) {
    expect(stored).not.toContain(key);
    expect(created.text).not.toContain(key);
  }
  const activated = await activate(scope, PLAIN_KEYS[0] as string);
  expect(activated.status).toBe(201);
  expect(await harness.db.select().from(activations).where(eq(activations.vendorId, owner.vendorId))).toHaveLength(1);

  const again = await upload(owner, { source: "csv", productId: scope.productId }, { name: "l.csv", content: CSV });
  expect(again.status).toBe(201);
  expect(json(again.text).report.tables.licenses).toEqual({ rows: 1, skipped: 2 });
  expect(json(again.text).report.tables.customers).toEqual({ rows: 1, skipped: 1 });
});

test("a CSV checked in test mode is not applied from live mode", async () => {
  const { owner, scope } = await setup();
  const content = [
    "customer_name,customer_ref,contact_emails,plan,expires_at,status,max_activations,features_add,license_key",
    "Initech,,it@initech.example,pro,,active,,,",
    "",
  ].join("\n");
  const created = await upload(owner, { source: "csv", productId: scope.productId }, { name: "l.csv", content });
  expect(created.status).toBe(201);
  const body = json(created.text);
  const live = await harness.request({ ...owner, mode: "live" }, "POST", `/v1/cloud/imports/${body.id}/apply`, {});
  expect((live.json as { code: string }).code).toBe("mode_mismatch");
  expect(await harness.db.select().from(licenses).where(eq(licenses.vendorId, owner.vendorId))).toHaveLength(0);
  const applied = await harness.request(owner, "POST", `/v1/cloud/imports/${body.id}/apply`, {});
  expect(applied.status).toBe(200);
});

test("an invalid CSV applies nothing and the report points at lines without echoing values", async () => {
  const { owner, scope } = await setup();
  const bad = [
    "customer_name,plan,expires_at,features_add,license_key",
    "Fine Co,pro,,,SECRET-KEY-VALUE-0001",
    "Other Co,nope,,,SECRET-KEY-VALUE-0002",
    "Third Co,pro,not-a-date,missing,SECRET-KEY-VALUE-0003",
  ].join("\n");
  const created = await upload(owner, { source: "csv", productId: scope.productId }, { name: "l.csv", content: bad });
  expect([created.status, json(created.text).code]).toEqual([422, "import_invalid"]);
  expect(created.text).not.toContain("SECRET-KEY-VALUE");
  const blockers = json(created.text).report.blockers as { line: number; detail: string; field: string }[];
  expect(blockers).toContainEqual(expect.objectContaining({ line: 3, field: "plan", detail: "unknown_plan" }));
  expect(blockers).toContainEqual(expect.objectContaining({ line: 4, field: "expires_at" }));
  expect(await harness.db.select().from(licenses).where(eq(licenses.vendorId, owner.vendorId))).toHaveLength(0);
  expect(await harness.db.select().from(customers).where(eq(customers.vendorId, owner.vendorId))).toHaveLength(0);
  const [stored] = await harness.db.select().from(dataImports).where(eq(dataImports.vendorId, owner.vendorId));
  expect(stored?.status).toBe("failed");
  expect(await everythingStored()).not.toContain("SECRET-KEY-VALUE");

  const unknownColumn = await upload(
    owner,
    { source: "csv", productId: scope.productId },
    { name: "l.csv", content: "customer_name,plan,surprise\nA,pro,x\n" },
  );
  expect(unknownColumn.status).toBe(422);
});

function keygenFixture(
  productName: string,
  keys: readonly string[] = [PLAIN_KEYS[2] as string, PLAIN_KEYS[3] as string],
) {
  const resource = (type: string, id: string, attributes: object, relationships: object = {}) => ({
    id,
    type,
    attributes,
    relationships,
  });
  const rel = (type: string, id: string) => ({ data: { type, id } });
  return {
    products: [
      resource("products", "kgp-1", { name: productName }),
      resource("products", "kgp-2", { name: "Keygen Extra Tool" }),
    ],
    entitlements: [resource("entitlements", "kge-1", { code: "REPORTS_EXPORT", name: "Reports export" })],
    policies: [
      resource(
        "policies",
        "kgpol-1",
        { name: "Keygen Team", maxMachines: 4, duration: 31536000 },
        { product: rel("products", "kgp-1") },
      ),
      resource("policies", "kgpol-2", { name: "Extra Plan", maxMachines: null }, { product: rel("products", "kgp-2") }),
    ],
    users: [resource("users", "kgu-1", { email: "dev@keygen-customer.example", firstName: "Dana", lastName: "Dev" })],
    licenses: [
      resource(
        "licenses",
        "kgl-1",
        { key: keys[0], expiry: "2099-06-30T00:00:00.000Z", status: "ACTIVE", maxMachines: 2 },
        { policy: rel("policies", "kgpol-1"), user: rel("users", "kgu-1") },
      ),
      resource(
        "licenses",
        "kgl-2",
        { key: keys[1], expiry: null, status: "SUSPENDED", suspended: true },
        { policy: rel("policies", "kgpol-1") },
      ),
    ],
    policyEntitlements: { "kgpol-1": ["kge-1"], "kgpol-2": [] } as Record<string, string[]>,
  };
}

function fakeKeygen(data: ReturnType<typeof keygenFixture>) {
  const seen: { url: string; authorization: string | null }[] = [];
  const fetch: Deps["outbound"]["fetch"] = async (input, init) => {
    const url = new URL(String(input));
    seen.push({ url: url.toString(), authorization: new Headers(init?.headers).get("authorization") });
    if (new Headers(init?.headers).get("authorization") !== `Bearer ${TOKEN}`) {
      return new Response("{}", { status: 401 });
    }
    const match = /^\/v1\/accounts\/acme-account\/(\w+)(?:\/([\w-]+)\/entitlements)?$/.exec(url.pathname);
    if (!match) {
      return new Response("{}", { status: 404 });
    }
    const [, resource, policy] = match;
    const list =
      resource === "policies" && policy
        ? (data.policyEntitlements[policy] ?? []).map((id) => ({ id, type: "entitlements" }))
        : ((data as unknown as Record<string, unknown[]>)[policy ? "x" : (resource as string)] ?? []);
    const size = Number(url.searchParams.get("page[size]"));
    const page = Number(url.searchParams.get("page[number]"));
    return Response.json({ data: list.slice((page - 1) * size, page * size) });
  };
  return { fetch, seen };
}

test("Keygen imports through its read-only API: the token is never stored or returned and an imported key activates", async () => {
  const { owner, scope, slug } = await setup();
  const data = keygenFixture(slug.replace(/-/g, " "));
  const server = fakeKeygen(data);
  const deps: Deps = { ...harness.deps, outbound: { ...harness.deps.outbound, fetch: server.fetch } };
  const client = harness.withRoutes(ROUTE_MODULES, AUTHZ_MATRIX, deps);

  const denied = await upload(
    owner,
    { source: "keygen", keygenAccount: "acme-account", keygenToken: "wrong" },
    undefined,
    client.app,
  );
  expect([denied.status, json(denied.text).code]).toEqual([422, "import_invalid"]);
  expect(json(denied.text).report.blockers).toContainEqual(expect.objectContaining({ code: "keygen_unauthorized" }));
  expect(denied.text).not.toContain("wrong");

  const created = await upload(
    owner,
    { source: "keygen", keygenAccount: "acme-account", keygenToken: TOKEN },
    undefined,
    client.app,
  );
  expect(created.status).toBe(201);
  const body = json(created.text);
  expect(body).toMatchObject({ source: "keygen", status: "ready" });
  expect(body.report.tables).toMatchObject({
    products: { rows: 1, skipped: 1 },
    plans: { rows: 2, skipped: 0 },
    features: { rows: 1 },
    customers: { rows: 2 },
    licenses: { rows: 2 },
  });
  expect(body.report.warnings).toEqual({ unlimitedMachines: 1 });
  expect(server.seen.length).toBeGreaterThan(5);
  expect(created.text).not.toContain(TOKEN);
  expect(await harness.db.select().from(licenses).where(eq(licenses.vendorId, owner.vendorId))).toHaveLength(0);

  const applied = await client.request(owner, "POST", `/v1/cloud/imports/${body.id}/apply`, {});
  expect(applied.status).toBe(200);
  expect(JSON.stringify(applied.json)).not.toContain(TOKEN);

  const imported = await harness.db.select().from(licenses).where(eq(licenses.vendorId, owner.vendorId));
  expect(imported).toHaveLength(2);
  expect(imported.map((row) => row.status).sort()).toEqual(["active", "suspended"]);
  const [team] = await harness.db.select().from(plans).where(eq(plans.slug, "keygen-team"));
  expect(team).toMatchObject({ maxActivations: 4, termDefault: "fixed" });
  expect(
    (await harness.db.select().from(productFeatures).where(eq(productFeatures.vendorId, owner.vendorId)))
      .map((row) => row.key)
      .sort(),
  ).toEqual(["reports", "reports_export"]);
  const created2 = await harness.db.select().from(products).where(eq(products.slug, "keygen-extra-tool"));
  expect(created2).toHaveLength(1);
  const [dana] = await harness.db.select().from(customers).where(eq(customers.externalRef, "keygen:user:kgu-1"));
  expect(dana?.name).toBe("Dana Dev");

  const keys = await harness.db.select().from(licenseKeys).where(eq(licenseKeys.vendorId, owner.vendorId));
  expect(keys.every((key) => key.keyPrefix === "")).toBe(true);
  const stored = await everythingStored();
  for (const secret of [TOKEN, ...PLAIN_KEYS]) {
    expect(stored).not.toContain(secret);
  }
  const [row] =
    await harness.sql`select count(*)::int as total from data_imports where mapping::text like ${`%${TOKEN}%`} or report::text like ${`%${TOKEN}%`}`;
  expect(row?.total).toBe(0);
  const eventText = await harness.db.select({ data: events.data }).from(events);
  expect(JSON.stringify(eventText)).not.toContain(TOKEN);

  const activated = await activate(scope, PLAIN_KEYS[2] as string);
  expect(activated.status).toBe(201);
  const suspended = await activate(scope, PLAIN_KEYS[3] as string);
  expect(suspended.status).toBeGreaterThanOrEqual(400);
});

test("Keygen imports from its export file and a repeated import skips what exists", async () => {
  const { owner, slug } = await setup();
  const taken = { name: "keygen.json", content: JSON.stringify(keygenFixture(slug.replace(/-/g, " "))) };
  const clash = await upload(owner, { source: "keygen" }, taken);
  expect([clash.status, json(clash.text).report.blockers]).toEqual([422, [{ code: "key_in_use" }]]);
  const data = keygenFixture(slug.replace(/-/g, " "), ["OWN-AAAA-5555-BBBB", "OWN-CCCC-6666-DDDD"]);
  const file = { name: "keygen.json", content: JSON.stringify(data) };
  const first = await upload(owner, { source: "keygen" }, file);
  expect([first.status, first.text]).toEqual([201, expect.anything()]);
  const applied = await harness.request(owner, "POST", `/v1/cloud/imports/${json(first.text).id}/apply`, {});
  expect(applied.status).toBe(200);
  const second = await upload(owner, { source: "keygen" }, file);
  expect(second.status).toBe(201);
  expect(json(second.text).report.tables).toMatchObject({
    licenses: { rows: 0, skipped: 2 },
    plans: { rows: 0, skipped: 2 },
    customers: { rows: 0, skipped: 2 },
  });
  const broken = await upload(owner, { source: "keygen" }, { name: "x.json", content: "{not json" });
  expect(broken.status).toBe(422);
  const missing = await upload(owner, { source: "keygen" });
  expect(missing.status).toBe(422);
  const [counted] = await harness.sql`select count(*)::int as total from licenses where vendor_id = ${owner.vendorId}`;
  expect(counted?.total).toBe(2);
});

const KEYLESS_CSV = [
  "customer_name,customer_ref,contact_emails,plan,expires_at,status,max_activations,features_add,license_key",
  "Initech,initech,it@initech.example,pro,,active,,,",
  "",
].join("\n");

test("without data.portability in self-hosted, CSV and Keygen answer feature_not_licensed and an export of Marquekey still imports", async () => {
  const { owner, scope } = await setup();
  const ready = await upload(
    owner,
    { source: "csv", productId: scope.productId },
    { name: "l.csv", content: KEYLESS_CSV },
  );
  expect(ready.status).toBe(201);
  const locked = harness.withRoutes(ROUTE_MODULES, AUTHZ_MATRIX, {
    ...harness.apiDeps,
    marquekeyPublicKeys: ["unused"],
  });
  const csv = await upload(
    owner,
    { source: "csv", productId: scope.productId },
    { name: "l.csv", content: KEYLESS_CSV },
    locked.app,
  );
  expect([csv.status, json(csv.text).code]).toEqual([403, "feature_not_licensed"]);
  const keygen = await upload(
    owner,
    { source: "keygen", keygenAccount: "acme", keygenToken: TOKEN },
    undefined,
    locked.app,
  );
  expect([keygen.status, json(keygen.text).code]).toEqual([403, "feature_not_licensed"]);
  const apply = await locked.request(owner, "POST", `/v1/cloud/imports/${json(ready.text).id}/apply`, {});
  expect([apply.status, (apply.json as { code: string }).code]).toEqual([403, "feature_not_licensed"]);
  expect(await harness.db.select().from(licenses).where(eq(licenses.vendorId, owner.vendorId))).toHaveLength(0);
  const marquekey = await upload(
    owner,
    { source: "marquekey", passphrase: "correct horse battery staple" },
    { name: "export.age", content: "not an export" },
    locked.app,
  );
  expect([marquekey.status, json(marquekey.text).code]).toEqual([422, "import_invalid"]);
});

test("a Keygen API that fails answers keygen_unreachable without its status", async () => {
  const { owner } = await setup();
  const failing = (async () => new Response("down", { status: 503 })) as unknown as Deps["outbound"]["fetch"];
  const deps: Deps = { ...harness.deps, outbound: { ...harness.deps.outbound, fetch: failing } };
  const client = harness.withRoutes(ROUTE_MODULES, AUTHZ_MATRIX, deps);
  const refused = await upload(
    owner,
    { source: "keygen", keygenAccount: "acme", keygenToken: TOKEN },
    undefined,
    client.app,
  );
  expect(refused.status).toBe(422);
  expect(json(refused.text).report.blockers).toEqual([{ code: "keygen_unreachable" }]);
  expect(refused.text).not.toContain("503");
});

test("the tabular import writes customers, contacts and keys only through their features", async () => {
  const folder = new URL("./", import.meta.url);
  const sources = (await readdir(folder)).filter((file) => file.endsWith(".ts") && !file.endsWith(".test.ts"));
  for (const file of sources) {
    const text = await readFile(new URL(file, folder), "utf8");
    expect([file, /\.insert\((customers|contacts|licenseKeys)\)/.test(text)]).toEqual([file, false]);
  }
});
