import { expect, test } from "bun:test";
import { productRoleGrants } from "@marquekey/db/enterprise/roles";
import { scimGroupMembers, scimGroups } from "@marquekey/db/enterprise/scim";
import { ssoConnections } from "@marquekey/db/enterprise/sso";
import { events } from "@marquekey/db/events";
import { makeApiKey } from "@marquekey/db/testing/api-keys.factory";
import { createFixtureContext, fixtureId, seededRandom } from "@marquekey/db/testing/fixtures";
import { makeProduct } from "@marquekey/db/testing/products.factory";
import { makeReseller } from "@marquekey/db/testing/resellers.factory";
import { makeVendor } from "@marquekey/db/testing/vendors.factory";
import type { Role } from "@marquekey/platform/roles";
import { and, eq } from "drizzle-orm";
import { Hono } from "hono";
import { createApp } from "../../app.ts";
import { AUTHZ_MATRIX } from "../../infra/authz.registry.ts";
import { CLIENT_IP_HEADER } from "../../infra/client-ip.ts";
import type { AppEnv, Deps } from "../../infra/context.ts";
import { AppError } from "../../infra/errors.ts";
import { problem } from "../../infra/http.ts";
import { ALL_POLICIES } from "../../infra/policies.registry.ts";
import { ROUTE_MODULES } from "../../infra/routes.registry.ts";
import { type TestPrincipal, useHarness } from "../../infra/testing.ts";
import { startMarquekeyIssuer } from "../../license/license.test-lab.ts";

const random = seededRandom("roles");
const harness = useHarness("roles");
const METHODS = ["get", "post", "put", "patch", "delete"] as const;
const TIMEOUT = Number(process.env.MARQUEKEY_AUTHZ_TIMEOUT_SECONDS ?? 120) * 1000;

let tenants = 0;

async function tenant() {
  tenants += 1;
  const vendorId = fixtureId(random, "ven_");
  const products: string[] = [];
  for (const slot of [0, 1]) {
    const productId = fixtureId(random, "prod_");
    const ctx = createFixtureContext(harness.sql, {
      seed: `roles:${tenants}:${slot}`,
      tenant: { vendorId, productId, mode: "test", resellerId: null },
    });
    await makeVendor(ctx);
    await makeProduct(ctx);
    products.push(productId);
  }
  const [productA = "", productB = ""] = products;
  const owner: TestPrincipal = { vendorId, mode: "test", resellerId: null, role: "owner" };
  const admin: TestPrincipal = { vendorId, mode: "test", resellerId: null, role: "admin" };
  const member = async (role: Role) => {
    const user = await harness.createUser({ vendorId, role });
    const principal: TestPrincipal = { vendorId, mode: "test", resellerId: null, role, userId: user.userId };
    return { userId: user.userId, principal };
  };
  return { vendorId, productA, productB, owner, admin, member };
}

const grant = (subjectId: string, productId: string, extra: object, subjectKind = "user") => ({
  subjectKind,
  subjectId,
  productId,
  ...extra,
});

const ids = (body: unknown) => ((body as { data: { id: string }[] }).data ?? []).map((row) => row.id).sort();

test("a custom role keeps only the levels of its creator and its name is unique", async () => {
  const { admin, member } = await tenant();
  const created = await harness.request(admin, "POST", "/v1/roles", {
    name: "Renewals desk",
    permissions: { "customers:manage": "read", "licenses:operate": "full", "plans:manage": "none" },
  });
  expect(created.status).toBe(201);
  expect(created.json).toMatchObject({
    name: "Renewals desk",
    permissions: { "customers:manage": "read", "licenses:operate": "full", "plans:manage": "none" },
    grantCount: 0,
  });
  const taken = await harness.request(admin, "POST", "/v1/roles", {
    name: "renewals DESK",
    permissions: { "customers:manage": "read" },
  });
  expect(taken.json).toMatchObject({ code: "role_exists" });
  const empty = await harness.request(admin, "POST", "/v1/roles", { name: "Empty", permissions: {} });
  expect(empty.status).toBe(400);
  const developer = await member("developer");
  const denied = await harness.request(developer.principal, "POST", "/v1/roles", {
    name: "Nope",
    permissions: { "customers:manage": "read" },
  });
  expect(denied.status).toBe(403);
  const id = (created.json as { id: string }).id;
  const renamed = await harness.request(admin, "PATCH", `/v1/roles/${id}`, {
    name: "Renewals",
    permissions: { "licenses:operate": "test" },
  });
  expect(renamed.json).toMatchObject({
    name: "Renewals",
    permissions: { "licenses:operate": "test", "customers:manage": "none" },
  });
  const archived = await harness.request(admin, "POST", `/v1/roles/${id}/archive`);
  expect(archived.json).toMatchObject({ archivedAt: expect.any(String) });
  const listed = await harness.request(admin, "GET", "/v1/roles");
  expect(ids(listed.json)).toEqual([]);
  const withArchived = await harness.request(admin, "GET", "/v1/roles?archived=include");
  expect(ids(withArchived.json)).toEqual([id]);
});

test("nobody gives a grant wider than what they have on that product", async () => {
  const { productA, productB, owner, admin, member } = await tenant();
  const narrowed = await member("admin");
  const target = await member("none");
  await harness.request(owner, "POST", "/v1/product-grants", grant(narrowed.userId, productA, { role: "viewer" }));
  const wider = await harness.request(
    narrowed.principal,
    "POST",
    "/v1/product-grants",
    grant(target.userId, productA, { role: "sales" }),
  );
  expect(wider.status).toBe(403);
  expect(wider.json).toMatchObject({ code: "grant_wider_than_creator" });
  const elsewhere = await harness.request(
    narrowed.principal,
    "POST",
    "/v1/product-grants",
    grant(target.userId, productB, { role: "sales" }),
  );
  expect(elsewhere.status).toBe(201);
  const again = await harness.request(
    admin,
    "POST",
    "/v1/product-grants",
    grant(target.userId, productB, { role: "viewer" }),
  );
  expect(again.json).toMatchObject({ code: "grant_exists" });
  const ownerId = (await harness.preparePrincipal(owner)).userId;
  const onOwner = await harness.request(
    admin,
    "POST",
    "/v1/product-grants",
    grant(ownerId, productA, { role: "viewer" }),
  );
  expect(onOwner.status).toBe(403);
  const both = await harness.request(admin, "POST", "/v1/product-grants", {
    ...grant(target.userId, productA, { role: "viewer" }),
    customRoleId: fixtureId(random, "crl_"),
  });
  expect(both.status).toBe(400);
});

test("removing a grant never leaves its subject with more than the remover has on that product", async () => {
  const { vendorId, productA, owner, admin, member } = await tenant();
  const narrowed = await member("admin");
  const peer = await member("admin");
  const widened = await member("viewer");
  const grouped = await member("admin");
  const own = await harness.request(
    owner,
    "POST",
    "/v1/product-grants",
    grant(narrowed.userId, productA, { role: "viewer" }),
  );
  const ofPeer = await harness.request(
    owner,
    "POST",
    "/v1/product-grants",
    grant(peer.userId, productA, { role: "viewer" }),
  );
  const widening = await harness.request(
    owner,
    "POST",
    "/v1/product-grants",
    grant(widened.userId, productA, { role: "developer" }),
  );
  const connectionId = fixtureId(random, "sso_");
  const groupId = fixtureId(random, "scim_");
  await harness.db
    .insert(ssoConnections)
    .values({ id: connectionId, vendorId, protocol: "oidc", name: "Directory", config: {} });
  await harness.db
    .insert(scimGroups)
    .values({ id: groupId, vendorId, ssoConnectionId: connectionId, displayName: "Admins" });
  await harness.db.insert(scimGroupMembers).values({ vendorId, scimGroupId: groupId, userId: grouped.userId });
  const ofGroup = await harness.request(
    owner,
    "POST",
    "/v1/product-grants",
    grant(groupId, productA, { role: "viewer" }, "scim_group"),
  );
  const ownerId = (await harness.preparePrincipal(owner)).userId;
  const key = await makeApiKey(
    createFixtureContext(harness.sql, {
      seed: "roles:removal-key",
      tenant: { vendorId, productId: productA, mode: "test", resellerId: null },
    }),
    { createdBy: ownerId, scopes: ["customers:write"] },
  );
  const ofKey = await harness.request(
    owner,
    "POST",
    "/v1/product-grants",
    grant(key.id, productA, { role: "viewer" }, "api_key"),
  );
  const idOf = (response: { json: unknown }) => (response.json as { id: string }).id;
  const remove = (who: TestPrincipal, response: { json: unknown }) =>
    harness.request(who, "DELETE", `/v1/product-grants/${idOf(response)}`);
  for (const target of [own, ofPeer, ofKey]) {
    const refused = await remove(narrowed.principal, target);
    expect([refused.status, refused.json]).toMatchObject([403, { code: "grant_wider_than_creator" }]);
  }
  const groupRefused = await remove(narrowed.principal, ofGroup);
  expect([groupRefused.status, groupRefused.json]).toMatchObject([403, { code: "grant_wider_than_creator" }]);
  expect((await remove(narrowed.principal, widening)).status).toBe(200);
  expect((await remove(admin, ofPeer)).status).toBe(200);
  expect((await remove(admin, ofGroup)).status).toBe(200);
  expect((await remove(owner, ofKey)).status).toBe(200);
  expect((await remove(owner, own)).status).toBe(200);
  const remaining = await harness.db
    .select({ id: productRoleGrants.id })
    .from(productRoleGrants)
    .where(eq(productRoleGrants.vendorId, vendorId));
  expect(remaining).toEqual([]);
});

test("editing a custom role never widens it past the editor on a product where it is granted", async () => {
  const { productA, owner, admin, member } = await tenant();
  const narrowed = await member("admin");
  const role = await harness.request(owner, "POST", "/v1/roles", {
    name: "Reader",
    permissions: { "customers:manage": "read", "licenses:manage": "read" },
  });
  const roleId = (role.json as { id: string }).id;
  await harness.request(
    owner,
    "POST",
    "/v1/product-grants",
    grant(narrowed.userId, productA, { customRoleId: roleId }),
  );
  const widened = await harness.request(narrowed.principal, "PATCH", `/v1/roles/${roleId}`, {
    permissions: { "customers:manage": "full", "licenses:manage": "read", "plans:manage": "full" },
  });
  expect([widened.status, widened.json]).toMatchObject([
    403,
    { code: "grant_wider_than_creator", permissions: ["plans:manage", "customers:manage"] },
  ]);
  const narrowedRole = await harness.request(narrowed.principal, "PATCH", `/v1/roles/${roleId}`, {
    permissions: { "customers:manage": "read" },
  });
  expect(narrowedRole.json).toMatchObject({ permissions: { "customers:manage": "read", "licenses:manage": "none" } });
  const byAdmin = await harness.request(admin, "PATCH", `/v1/roles/${roleId}`, {
    permissions: { "customers:manage": "full" },
  });
  expect(byAdmin.json).toMatchObject({ permissions: { "customers:manage": "full" } });
  const byOwner = await harness.request(owner, "PATCH", `/v1/roles/${roleId}`, {
    permissions: { "customers:manage": "full", "plans:manage": "full" },
  });
  expect(byOwner.json).toMatchObject({ permissions: { "plans:manage": "full" } });
});

test("a none member with a grant sees and edits only its product", async () => {
  const { productA, productB, admin, member } = await tenant();
  const restricted = await member("none");
  expect((await harness.request(restricted.principal, "GET", "/v1/products")).status).toBe(403);
  await harness.request(admin, "POST", "/v1/product-grants", grant(restricted.userId, productA, { role: "admin" }));
  const listed = await harness.request(restricted.principal, "GET", "/v1/products");
  expect(listed.status).toBe(200);
  expect(ids(listed.json)).toEqual([productA]);
  expect((await harness.request(restricted.principal, "GET", `/v1/products/${productB}`)).status).toBe(404);
  const edited = await harness.request(restricted.principal, "PATCH", `/v1/products/${productA}`, { name: "Renamed" });
  expect(edited.status).toBe(200);
  expect(
    (await harness.request(restricted.principal, "PATCH", `/v1/products/${productB}`, { name: "No" })).status,
  ).toBe(403);
  expect(
    (await harness.request(restricted.principal, "POST", "/v1/products", { name: "New", slug: "new-one" })).status,
  ).toBe(403);
  expect((await harness.request(restricted.principal, "GET", "/v1/api-keys")).status).toBe(403);
});

test("a grant narrows the vendor role on its product and widens it only there", async () => {
  const { productA, productB, admin, member } = await tenant();
  const patch = (principal: TestPrincipal, productId: string) =>
    harness.request(principal, "PATCH", `/v1/products/${productId}`, { name: "Renamed" });
  const narrowed = await member("admin");
  await harness.request(admin, "POST", "/v1/product-grants", grant(narrowed.userId, productA, { role: "viewer" }));
  expect((await patch(narrowed.principal, productA)).json).toMatchObject({ code: "catalog_requires_live" });
  expect((await patch(narrowed.principal, productB)).status).toBe(200);
  const listed = await harness.request(narrowed.principal, "GET", "/v1/products");
  expect(ids(listed.json)).toEqual([productA, productB].sort());
  const widened = await member("viewer");
  await harness.request(admin, "POST", "/v1/product-grants", grant(widened.userId, productA, { role: "admin" }));
  expect((await patch(widened.principal, productA)).status).toBe(200);
  expect((await patch(widened.principal, productB)).json).toMatchObject({ code: "catalog_requires_live" });
  expect(
    (await harness.request(widened.principal, "POST", "/v1/products", { name: "New", slug: "new-two" })).status,
  ).toBe(403);
});

test("a custom role grant applies its levels and an archived role stops giving them", async () => {
  const { productA, admin, member } = await tenant();
  const restricted = await member("none");
  const role = await harness.request(admin, "POST", "/v1/roles", {
    name: "Product reader",
    permissions: { "products:manage": "read" },
  });
  const roleId = (role.json as { id: string }).id;
  await harness.request(
    admin,
    "POST",
    "/v1/product-grants",
    grant(restricted.userId, productA, { customRoleId: roleId }),
  );
  expect(ids((await harness.request(restricted.principal, "GET", "/v1/products")).json)).toEqual([productA]);
  expect(
    (await harness.request(restricted.principal, "PATCH", `/v1/products/${productA}`, { name: "No" })).status,
  ).toBe(403);
  await harness.request(admin, "POST", `/v1/roles/${roleId}/archive`);
  expect((await harness.request(restricted.principal, "GET", "/v1/products")).status).toBe(403);
});

test("an API key grant takes only a fixed role and cuts the key to its product", async () => {
  const { vendorId, productA, productB, owner, admin } = await tenant();
  const ownerId = (await harness.preparePrincipal(owner)).userId;
  const ctx = createFixtureContext(harness.sql, {
    seed: "roles:key",
    tenant: { vendorId, productId: productA, mode: "test", resellerId: null },
  });
  const key = await makeApiKey(ctx, { createdBy: ownerId });
  const custom = await harness.request(admin, "POST", "/v1/roles", {
    name: "Key role",
    permissions: { "products:manage": "read" },
  });
  const refused = await harness.request(
    admin,
    "POST",
    "/v1/product-grants",
    grant(key.id, productA, { customRoleId: (custom.json as { id: string }).id }, "api_key"),
  );
  expect(refused.status).toBe(400);
  const created = await harness.request(
    admin,
    "POST",
    "/v1/product-grants",
    grant(key.id, productA, { role: "viewer" }, "api_key"),
  );
  expect(created.status).toBe(201);
  const cut: TestPrincipal = {
    vendorId,
    mode: "test",
    resellerId: null,
    role: "owner",
    credential: "api_key",
    keyGrants: [{ productId: productA, role: "viewer" }],
  };
  expect(ids((await harness.request(cut, "GET", "/v1/products")).json)).toEqual([productA]);
  expect((await harness.request(cut, "GET", `/v1/products/${productB}`)).status).toBe(404);
  expect((await harness.request(cut, "PATCH", `/v1/products/${productA}`, { name: "No" })).status).toBe(403);
  expect((await harness.request(cut, "POST", "/v1/products", { name: "New", slug: "new-key" })).status).toBe(403);
});

test("the grant of a live API key is not deleted from test mode and is from live", async () => {
  const { vendorId, productA, owner } = await tenant();
  const ownerId = (await harness.preparePrincipal(owner)).userId;
  const live: TestPrincipal = { ...owner, mode: "live" };
  const ctx = createFixtureContext(harness.sql, {
    seed: "roles:live-key",
    tenant: { vendorId, productId: productA, mode: "live", resellerId: null },
  });
  const key = await makeApiKey(ctx, { createdBy: ownerId });
  const created = await harness.request(
    live,
    "POST",
    "/v1/product-grants",
    grant(key.id, productA, { role: "viewer" }, "api_key"),
  );
  expect(created.status).toBe(201);
  const grantId = (created.json as { id: string }).id;
  expect(ids((await harness.request(owner, "GET", "/v1/product-grants")).json)).not.toContain(grantId);
  expect((await harness.request(owner, "DELETE", `/v1/product-grants/${grantId}`)).status).toBe(404);
  expect(await harness.db.select().from(productRoleGrants).where(eq(productRoleGrants.id, grantId))).toHaveLength(1);
  expect((await harness.request(live, "DELETE", `/v1/product-grants/${grantId}`)).status).toBe(200);
});

test("a grant to a SCIM group reaches its members", async () => {
  const { vendorId, productA, admin, member } = await tenant();
  const restricted = await member("none");
  const connectionId = fixtureId(random, "sso_");
  const groupId = fixtureId(random, "scim_");
  await harness.db
    .insert(ssoConnections)
    .values({ id: connectionId, vendorId, protocol: "oidc", name: "Directory", config: {} });
  await harness.db
    .insert(scimGroups)
    .values({ id: groupId, vendorId, ssoConnectionId: connectionId, displayName: "Sales" });
  await harness.db.insert(scimGroupMembers).values({ vendorId, scimGroupId: groupId, userId: restricted.userId });
  const created = await harness.request(
    admin,
    "POST",
    "/v1/product-grants",
    grant(groupId, productA, { role: "viewer" }, "scim_group"),
  );
  expect(created.status).toBe(201);
  expect(ids((await harness.request(restricted.principal, "GET", "/v1/products")).json)).toEqual([productA]);
});

test("removing a member drops its grants and every grant change is an event", async () => {
  const { vendorId, productA, admin, member } = await tenant();
  const restricted = await member("viewer");
  const created = await harness.request(
    admin,
    "POST",
    "/v1/product-grants",
    grant(restricted.userId, productA, { role: "sales" }),
  );
  const grantId = (created.json as { id: string }).id;
  const listed = await harness.request(admin, "GET", `/v1/product-grants?productId=${productA}`);
  expect(ids(listed.json)).toEqual([grantId]);
  expect((await harness.request(admin, "DELETE", `/v1/product-grants/${grantId}`)).status).toBe(200);
  await harness.request(admin, "POST", "/v1/product-grants", grant(restricted.userId, productA, { role: "sales" }));
  const membership = await harness.request(admin, "GET", "/v1/users");
  const row = (membership.json as { data: { id: string; userId: string }[] }).data.find(
    (user) => user.userId === restricted.userId,
  );
  expect((await harness.request(admin, "DELETE", `/v1/users/${row?.id}`)).status).toBe(200);
  expect(
    await harness.db
      .select()
      .from(productRoleGrants)
      .where(and(eq(productRoleGrants.vendorId, vendorId), eq(productRoleGrants.subjectId, restricted.userId))),
  ).toEqual([]);
  const actions = (
    await harness.db.select({ action: events.action }).from(events).where(eq(events.vendorId, vendorId))
  ).map((event) => event.action);
  expect(actions.filter((action) => action.startsWith("product_grant.")).toSorted()).toEqual([
    "product_grant.created",
    "product_grant.created",
    "product_grant.deleted",
  ]);
});

function operations() {
  const app = createApp(harness.deps, ROUTE_MODULES);
  const doc = app.getOpenAPI31Document({ openapi: "3.1.0", info: { title: "roles", version: "0" } }) as {
    paths?: Record<
      string,
      Partial<Record<(typeof METHODS)[number], { operationId?: string; "x-auth-policy"?: string }>>
    >;
  };
  return Object.entries(doc.paths ?? {}).flatMap(([path, item]) =>
    METHODS.flatMap((method) => {
      const operation = item[method];
      const policy = ALL_POLICIES.find((candidate) => candidate.name === operation?.["x-auth-policy"]);
      return operation && policy?.scope === "vendor"
        ? [{ method, path, operationId: operation.operationId ?? "", policy }]
        : [];
    }),
  );
}

async function effective(deps: Deps, principal: TestPrincipal, mode: "test" | "live") {
  const seen = new Map<string, string>();
  for (const { method, path, operationId, policy } of operations()) {
    const app = new Hono<AppEnv>();
    app.use("*", async (c, next) => {
      c.set("deps", deps);
      c.set("authz", AUTHZ_MATRIX);
      c.set("locale", "en");
      c.set("clientIp", "203.0.113.10");
      c.set("operationId", operationId);
      await next();
    });
    app.on(method.toUpperCase(), path.replace(/\{(\w+)\}/g, ":$1"), policy.middleware, (c) =>
      c.json({ productIds: c.var.principal?.productIds ?? null }),
    );
    app.onError((error, c) => {
      if (error instanceof AppError) {
        return problem(c, error);
      }
      throw error;
    });
    const headers = await harness.credentialHeaders({ ...principal, mode });
    const response = await app.request(path.replace(/\{(\w+)\}/g, "x"), {
      method: method.toUpperCase(),
      headers: { ...headers, [CLIENT_IP_HEADER]: "203.0.113.10" },
    });
    const body = response.status === 200 ? ((await response.json()) as { productIds: string[] | null }) : null;
    seen.set(`${mode} ${method} ${path}`, body ? JSON.stringify(body.productIds?.toSorted() ?? "all") : "denied");
  }
  return seen;
}

function gains(before: Map<string, string>, after: Map<string, string>): string[] {
  return [...after].flatMap(([route, now]) => {
    const then = before.get(route) ?? "denied";
    if (now === "denied" || now === then) {
      return [];
    }
    if (then === "denied" || now === '"all"') {
      return [`${route}: ${then} -> ${now}`];
    }
    const allowed = then === '"all"' ? null : new Set(JSON.parse(then) as string[]);
    const extra = (JSON.parse(now) as string[]).filter((id) => allowed !== null && !allowed.has(id));
    return extra.length > 0 ? [`${route}: ${then} -> ${now}`] : [];
  });
}

test(
  "without the license every grant and custom role keeps cutting and no member gains a permission",
  async () => {
    const { productA, productB, admin, member } = await tenant();
    const custom = await harness.request(admin, "POST", "/v1/roles", {
      name: "Operator",
      permissions: { "licenses:operate": "full", "customers:manage": "read", "products:manage": "read" },
    });
    const customRoleId = (custom.json as { id: string }).id;
    const cases = [
      { role: "none" as const, grants: [{ productId: productA, role: "sales" }] },
      { role: "none" as const, grants: [{ productId: productA, customRoleId }] },
      { role: "viewer" as const, grants: [{ productId: productA, role: "admin" }] },
      { role: "admin" as const, grants: [{ productId: productA, role: "viewer" }] },
      {
        role: "developer" as const,
        grants: [
          { productId: productA, role: "viewer" },
          { productId: productB, role: "sales" },
        ],
      },
      { role: "sales" as const, grants: [] },
    ];
    const principals: TestPrincipal[] = [];
    for (const entry of cases) {
      const created = await member(entry.role);
      for (const assigned of entry.grants) {
        const response = await harness.request(
          admin,
          "POST",
          "/v1/product-grants",
          grant(created.userId, assigned.productId, assigned),
        );
        expect(response.status).toBe(201);
      }
      principals.push(created.principal);
    }
    const before = await Promise.all(
      principals.map(
        async (principal) =>
          new Map([
            ...(await effective(harness.deps, principal, "test")),
            ...(await effective(harness.deps, principal, "live")),
          ]),
      ),
    );
    const issuer = await startMarquekeyIssuer(harness.clock.now);
    try {
      const locked: Deps = { ...harness.deps, marquekeyPublicKeys: [issuer.publicKey] };
      const routes = harness.withRoutes(ROUTE_MODULES, AUTHZ_MATRIX, locked);
      const lockedOut = await routes.request(admin, "POST", "/v1/roles", {
        name: "Later",
        permissions: { "customers:manage": "read" },
      });
      expect(lockedOut.json).toMatchObject({ code: "feature_not_licensed", capability: "auth.productRoles" });
      const noGrant = await routes.request(
        admin,
        "POST",
        "/v1/product-grants",
        grant("usr_x", productA, { role: "viewer" }),
      );
      expect(noGrant.json).toMatchObject({ code: "feature_not_licensed" });
      expect((await routes.request(admin, "PATCH", `/v1/roles/${customRoleId}`, { name: "Renamed" })).status).toBe(403);
      expect((await routes.request(admin, "GET", "/v1/roles")).status).toBe(200);
      for (const [index, principal] of principals.entries()) {
        const after = new Map([
          ...(await effective(locked, principal, "test")),
          ...(await effective(locked, principal, "live")),
        ]);
        const from = before[index] ?? new Map();
        expect(gains(from, after)).toEqual([]);
        expect(after).toEqual(from);
      }
      const listed = await routes.request(admin, "GET", "/v1/product-grants");
      const grantId = ids(listed.json)[0] ?? "";
      expect((await routes.request(admin, "DELETE", `/v1/product-grants/${grantId}`)).status).toBe(200);
      expect((await routes.request(admin, "POST", `/v1/roles/${customRoleId}/archive`)).status).toBe(200);
      const someone = await member("viewer");
      const users = await routes.request(admin, "GET", "/v1/users");
      const row = (users.json as { data: { id: string; userId: string }[] }).data.find(
        (user) => user.userId === someone.userId,
      );
      const toNone = await routes.request(admin, "PATCH", `/v1/users/${row?.id}`, { role: "none" });
      expect(toNone.json).toMatchObject({ code: "feature_not_licensed" });
    } finally {
      await issuer.close();
    }
  },
  TIMEOUT,
);

test("a grant never reaches a subject, a product or a role of another vendor", async () => {
  const mine = await tenant();
  const other = await tenant();
  const target = await mine.member("none");
  const stranger = await other.member("viewer");
  const foreignRole = await harness.request(other.admin, "POST", "/v1/roles", {
    name: "Foreign",
    permissions: { "products:manage": "read" },
  });
  const foreignRoleId = (foreignRole.json as { id: string }).id;
  const attempts = [
    grant(stranger.userId, mine.productA, { role: "viewer" }),
    grant(target.userId, other.productA, { role: "viewer" }),
    grant(target.userId, mine.productA, { customRoleId: foreignRoleId }),
  ];
  for (const attempt of attempts) {
    const response = await harness.request(mine.admin, "POST", "/v1/product-grants", attempt);
    expect(response.status).toBe(404);
  }
  const otherGrant = await harness.request(
    other.admin,
    "POST",
    "/v1/product-grants",
    grant(stranger.userId, other.productA, { role: "sales" }),
  );
  const otherGrantId = (otherGrant.json as { id: string }).id;
  expect((await harness.request(mine.admin, "DELETE", `/v1/product-grants/${otherGrantId}`)).status).toBe(404);
  expect(ids((await harness.request(mine.admin, "GET", "/v1/product-grants")).json)).not.toContain(otherGrantId);
});

test("a grant reaches the resellers and distribution brands of its product, and sales assigns reseller plans", async () => {
  const { vendorId, productA, productB, admin, member } = await tenant();
  const resellersOf: string[] = [];
  for (const productId of [productA, productB]) {
    const ctx = createFixtureContext(harness.sql, {
      seed: `roles:resellers:${productId}`,
      tenant: { vendorId, productId, mode: "test", resellerId: null },
    });
    resellersOf.push((await makeReseller(ctx)).id);
  }
  const restricted = await member("none");
  await harness.request(admin, "POST", "/v1/product-grants", grant(restricted.userId, productA, { role: "developer" }));
  const listed = await harness.request(restricted.principal, "GET", "/v1/resellers");
  expect(listed.status).toBe(200);
  expect(ids(listed.json)).toEqual(resellersOf.slice(0, 1));
  expect((await harness.request(restricted.principal, "GET", `/v1/resellers/${resellersOf[1]}`)).status).toBe(404);
  expect((await harness.request(restricted.principal, "GET", "/v1/distribution/brands")).status).toBe(200);
  const sales = await member("sales");
  const created = await harness.request(sales.principal, "POST", "/v1/resellers", {
    productId: productA,
    slug: "sold-by-sales",
    name: "Sold by sales",
    contactEmail: "partner@example.test",
  });
  expect(created.json).toMatchObject({ code: "invalid_request" });
  expect(
    (await harness.request(sales.principal, "PATCH", `/v1/resellers/${resellersOf[0]}`, { name: "No" })).status,
  ).toBe(403);
});
