import { beforeAll, expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { productRoleGrants, roleDefinitions } from "@marquekey/db/enterprise/roles";
import { scimGroupMembers, scimGroups } from "@marquekey/db/enterprise/scim";
import { ssoConnections } from "@marquekey/db/enterprise/sso";
import { createFixtureContext, fixtureId, seededRandom } from "@marquekey/db/testing/fixtures";
import { makeProduct } from "@marquekey/db/testing/products.factory";
import type { Role } from "@marquekey/platform/roles";
import { Hono } from "hono";
import { createApp } from "../app.ts";
import { AUTHZ_MATRIX } from "./authz.registry.ts";
import { CLIENT_IP_HEADER } from "./client-ip.ts";
import type { AppEnv } from "./context.ts";
import { AppError } from "./errors.ts";
import { problem } from "./http.ts";
import { ALL_POLICIES } from "./policies.registry.ts";
import { ROUTE_MODULES } from "./routes.registry.ts";
import { type TestPrincipal, useHarness } from "./testing.ts";

const METHODS = ["get", "post", "put", "patch", "delete"] as const;
const MATRIX_FILE = new URL("./authz.matrix.md", import.meta.url);
const TIMEOUT_SECONDS = Number(process.env.MARQUEKEY_AUTHZ_TIMEOUT_SECONDS ?? 120);
if (!Number.isInteger(TIMEOUT_SECONDS) || TIMEOUT_SECONDS < 1) {
  throw new Error("MARQUEKEY_AUTHZ_TIMEOUT_SECONDS must be a positive whole number of seconds");
}
const TIMEOUT = TIMEOUT_SECONDS * 1000;

interface Operation {
  operationId?: string;
  "x-auth-policy"?: string;
}

interface Column {
  name: string;
  principal: TestPrincipal | null;
}

const random = seededRandom("authz-matrix");
const vendor = fixtureId(random, "ven_");
const operatorVendor = fixtureId(random, "ven_");
const reseller = fixtureId(random, "rsl_");
const grantProduct = fixtureId(random, "prod_");
const customRole = fixtureId(random, "crl_");
const ssoConnection = fixtureId(random, "sso_");
const scimGroup = fixtureId(random, "scim_");

const inVendor = (mode: "test" | "live", extra: Partial<TestPrincipal> = {}): TestPrincipal => ({
  vendorId: vendor,
  mode,
  resellerId: null,
  ...extra,
});

const ROLE_COLUMNS = [
  ["own", "owner"],
  ["adm", "admin"],
  ["dev", "developer"],
  ["sal", "sales"],
  ["sup", "support"],
  ["vie", "viewer"],
  ["none", "none"],
] as const;

const RESELLER_COLUMNS = [
  ["rAdm", "reseller_admin"],
  ["rSal", "reseller_sales"],
  ["rSup", "reseller_support"],
  ["rVie", "reseller_viewer"],
] as const;

interface GrantColumn {
  name: string;
  role: Role;
  grant: { role: "admin" | "developer" | "sales" | "support" | "viewer" } | { customRoleId: string };
  viaGroup?: boolean;
  principal: TestPrincipal;
}

const GRANT_COLUMNS: GrantColumn[] = (
  [
    ["gSal", "none", { role: "sales" }],
    ["gCus", "none", { customRoleId: customRole }],
    ["gGrp", "none", { role: "support" }, true],
    ["gVie", "viewer", { role: "admin" }],
    ["gAdm", "admin", { role: "viewer" }],
  ] as const
).map(([name, role, grant, viaGroup]) => ({
  name,
  role,
  grant,
  viaGroup: viaGroup === true,
  principal: inVendor("test", { role }),
}));

const COLUMNS: Column[] = [
  { name: "anon", principal: null },
  ...ROLE_COLUMNS.map(([name, role]) => ({ name, principal: inVendor("test", { role }) })),
  ...ROLE_COLUMNS.map(([name, role]) => ({ name: `${name}L`, principal: inVendor("live", { role }) })),
  { name: "no2f", principal: inVendor("test", { role: "owner", hasSecondFactor: false }) },
  { name: "cli", principal: inVendor("test", { role: "owner", credential: "cli", modeMax: "live" }) },
  { name: "cliT", principal: inVendor("test", { role: "owner", credential: "cli", modeMax: "test" }) },
  { name: "cliL", principal: inVendor("live", { role: "owner", credential: "cli", modeMax: "test" }) },
  { name: "key", principal: inVendor("test", { role: "owner", credential: "api_key" }) },
  { name: "keyL", principal: inVendor("live", { role: "owner", credential: "api_key" }) },
  { name: "op", principal: { vendorId: operatorVendor, mode: "test", resellerId: null, isOperator: true } },
  ...RESELLER_COLUMNS.map(([name, resellerRole]) => ({
    name,
    principal: {
      vendorId: vendor,
      mode: "test" as const,
      resellerId: reseller,
      resellerRole,
      credential: "cookie" as const,
    },
  })),
  {
    name: "rKey",
    principal: { vendorId: vendor, mode: "test", resellerId: reseller, credential: "api_key" },
  },
  ...GRANT_COLUMNS.map(({ name, principal }) => ({ name, principal })),
  {
    name: "gKey",
    principal: inVendor("test", {
      role: "owner",
      credential: "api_key",
      keyGrants: [{ productId: grantProduct, role: "viewer" }],
    }),
  },
];

const harness = useHarness("authz_matrix", []);

function documentOperations() {
  const app = createApp(harness.deps, ROUTE_MODULES);
  const doc = app.getOpenAPI31Document({ openapi: "3.1.0", info: { title: "matrix", version: "0" } }) as {
    paths?: Record<string, Partial<Record<(typeof METHODS)[number], Operation>>>;
  };
  return Object.entries(doc.paths ?? {}).flatMap(([path, item]) =>
    METHODS.flatMap((method) => {
      const operation = item[method];
      return operation ? [{ method, path, operation }] : [];
    }),
  );
}

async function passes(method: string, path: string, operation: Operation, column: Column): Promise<boolean> {
  const policy = ALL_POLICIES.find((candidate) => candidate.name === operation["x-auth-policy"]);
  if (!policy) {
    throw new Error(`${method.toUpperCase()} ${path} has an unknown policy ${operation["x-auth-policy"]}`);
  }
  const app = new Hono<AppEnv>();
  app.use("*", async (c, next) => {
    c.set("deps", harness.deps);
    c.set("authz", AUTHZ_MATRIX);
    c.set("locale", "en");
    c.set("clientIp", "203.0.113.10");
    c.set("operationId", operation.operationId ?? "");
    await next();
  });
  app.on(method.toUpperCase(), path.replace(/\{(\w+)\}/g, ":$1"), policy.middleware, (c) => c.text("passed"));
  app.onError((error, c) => {
    if (error instanceof AppError) {
      return problem(c, error);
    }
    throw error;
  });
  const headers = column.principal ? await harness.credentialHeaders(column.principal) : {};
  const response = await app.request(path.replace(/\{(\w+)\}/g, "x"), {
    method: method.toUpperCase(),
    headers: { ...headers, [CLIENT_IP_HEADER]: "203.0.113.10" },
  });
  return response.status === 200 && (await response.text()) === "passed";
}

function expectedRows(markdown: string): Map<string, string> {
  const rows = new Map<string, string>();
  const lines = markdown.split("\n");
  const header = lines.findIndex((line) => line.startsWith("| Route |"));
  for (const line of lines.slice(header + 1)) {
    const match = /^\| `([A-Z]+ \S+)` \|(.*)\|$/.exec(line);
    if (match?.[1] && match[2] !== undefined) {
      rows.set(match[1], match[2].trim());
    }
  }
  return rows;
}

let expected: Map<string, string>;

async function seedGrants() {
  const owner = await harness.createUser({ vendorId: vendor, role: "owner" });
  await makeProduct(
    createFixtureContext(harness.sql, {
      seed: "authz-matrix:grants",
      tenant: { vendorId: vendor, productId: grantProduct, mode: "test", resellerId: null },
    }),
  );
  await harness.db.insert(roleDefinitions).values({
    id: customRole,
    vendorId: vendor,
    name: "Matrix operator",
    permissions: ["customers:manage=read", "licenses:manage=read", "licenses:operate=full", "products:manage=read"],
  });
  await harness.db
    .insert(ssoConnections)
    .values({ id: ssoConnection, vendorId: vendor, protocol: "oidc", name: "Matrix", config: {} });
  await harness.db
    .insert(scimGroups)
    .values({ id: scimGroup, vendorId: vendor, ssoConnectionId: ssoConnection, displayName: "Matrix" });
  for (const [index, column] of GRANT_COLUMNS.entries()) {
    const user = await harness.createUser({ vendorId: vendor, role: column.role });
    column.principal.userId = user.userId;
    if (column.viaGroup) {
      await harness.db
        .insert(scimGroupMembers)
        .values({ vendorId: vendor, scimGroupId: scimGroup, userId: user.userId });
    }
    await harness.db.insert(productRoleGrants).values({
      id: fixtureId(seededRandom(`authz-matrix:grant:${index}`), "prg_"),
      vendorId: vendor,
      productId: grantProduct,
      subjectKind: column.viaGroup ? "scim_group" : "user",
      subjectId: column.viaGroup ? scimGroup : user.userId,
      createdBy: owner.userId,
      ...("role" in column.grant ? { role: column.grant.role } : { customRoleId: column.grant.customRoleId }),
    });
  }
}

beforeAll(async () => {
  expected = expectedRows(await readFile(MATRIX_FILE, "utf8"));
  await seedGrants();
});

test("the header of the matrix names the principals in the order of the test", async () => {
  const markdown = await readFile(MATRIX_FILE, "utf8");
  expect(markdown).toContain(`| Route | ${COLUMNS.map((column) => column.name).join(" | ")} |`);
});

test("every route row of the matrix sits in the table of routes, after its header", async () => {
  const markdown = await readFile(MATRIX_FILE, "utf8");
  const routeShaped = markdown.split("\n").filter((line) => /^\| `[A-Z]+ \S+` \|/.test(line));
  expect(expectedRows(markdown).size).toBe(routeShaped.length);
});

test(
  "every route lets through exactly the principals of its row in authz.matrix.md",
  async () => {
    const actual = new Map<string, string>();
    for (const { method, path, operation } of documentOperations()) {
      const cells: string[] = [];
      for (const column of COLUMNS) {
        cells.push((await passes(method, path, operation, column)) ? "x" : ".");
      }
      actual.set(`${method.toUpperCase()} ${path}`, cells.join(" | "));
    }
    const render = (rows: Map<string, string>) =>
      [...rows]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([route, cells]) => `| \`${route}\` | ${cells} |`)
        .join("\n");
    expect(render(actual)).toBe(render(expected));
  },
  TIMEOUT,
);
