import { afterAll, beforeAll, beforeEach, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createOTP } from "@better-auth/utils/otp";
import type { LiveOrTest, Mode } from "@marquekey/contracts/primitives";
import { createDb, type Db } from "@marquekey/db";
import { apiKeys } from "@marquekey/db/api-keys";
import type { ResellerMemberRole } from "@marquekey/db/enterprise/resellers";
import { type GrantRole, productRoleGrants } from "@marquekey/db/enterprise/roles";
import { memberships } from "@marquekey/db/members";
import { productModes, products } from "@marquekey/db/products";
import { resellers } from "@marquekey/db/resellers";
import { API_ROLE, enableRowLevelSecurity, runtimeRoleStatements } from "@marquekey/db/rls";
import { type AuthMethod, sessions } from "@marquekey/db/sessions";
import { instanceSettings } from "@marquekey/db/settings";
import { makeActivation } from "@marquekey/db/testing/activations.factory";
import { makeCustomer } from "@marquekey/db/testing/customers.factory";
import { createTestDatabase, inCommit, migrateForTests } from "@marquekey/db/testing/database";
import {
  createFixtureContext,
  type FixtureContext,
  type FixtureSealer,
  type Tenant,
} from "@marquekey/db/testing/fixtures";
import { makeFloatingLease } from "@marquekey/db/testing/floating.factory";
import { makeLicense } from "@marquekey/db/testing/licenses.factory";
import { makePlan } from "@marquekey/db/testing/plans.factory";
import { ensureResellerMember, makeReseller } from "@marquekey/db/testing/resellers.factory";
import { seedSharedProduct } from "@marquekey/db/testing/seed-product";
import { ensureTenantMember } from "@marquekey/db/testing/users.factory";
import { twoFactors } from "@marquekey/db/two-factors";
import { accounts, users } from "@marquekey/db/users";
import { vendors } from "@marquekey/db/vendors";
import { type CompositeJwk, type SigningKey, signInstanceRequest, thumbprint } from "@marquekey/format/sign";
import { newId } from "@marquekey/platform/ids";
import type { Role } from "@marquekey/platform/roles";
import { SCOPES } from "@marquekey/platform/scopes";
import { generateSecret, hashSecret } from "@marquekey/platform/secrets";
import { addHours, numericDate, totpStep } from "@marquekey/platform/time";
import { generateKeyPair } from "@marquekey/root-signing";
import { hashPassword, symmetricEncrypt } from "better-auth/crypto";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import { createApp } from "../app.ts";
import { SESSION_COOKIE, signSessionToken } from "../sessions/sessions.better-auth.ts";
import { recoveryCodeStorage } from "../two-factors/two-factors.service.ts";
import { createAuthRuntime } from "./auth.ts";
import type { AuthzMatrix } from "./authz.registry.ts";
import { AUTHZ_MATRIX } from "./authz.registry.ts";
import { CLIENT_IP_HEADER } from "./client-ip.ts";
import { loadConfig } from "./config.ts";
import type { App, Deps } from "./context.ts";
import { createDeps } from "./deps.ts";
import { discoverExport } from "./discovery.ts";
import { silentLog } from "./logger.ts";
import type { RequestLogEntry } from "./request-logs.ts";
import { ROUTE_MODULES, type RouteModule } from "./routes.registry.ts";
import { FakeMail } from "./testing/mail.fake.ts";
import { FakeProviders } from "./testing/providers.fake.ts";
import { FakeStripe } from "./testing/stripe.fake.ts";

const SOURCE_ROOT = new URL("../", import.meta.url);
const PUBLIC_URL = "http://localhost";
const TEST_IP = "203.0.113.10";
const ROW_LEVEL_SECURITY = process.env.MARQUEKEY_TEST_ROW_LEVEL_SECURITY === "1";

export const testWithoutRowLevelSecurity = test.skipIf(ROW_LEVEL_SECURITY);

export const FIXED_NOW = new Date("2026-01-01T00:00:00.000Z");

export interface TestClock {
  now(): Date;
  set(at: Date): void;
  advance(milliseconds: number): void;
}

export interface TestResponse {
  status: number;
  text: string;
  json: unknown;
  headers: Headers;
}

export type CredentialKindForTests = "cookie" | "cli" | "api_key" | "instance";

export interface TestPrincipal {
  vendorId: string;
  mode: Mode;
  resellerId: string | null;
  role?: Role;
  resellerRole?: ResellerMemberRole;
  credential?: CredentialKindForTests;
  isActiveInstance?: boolean;
  isFloatingInstance?: boolean;
  scopes?: readonly string[];
  productIds?: readonly string[];
  keyGrants?: readonly { productId: string; role: GrantRole }[];
  isOperator?: boolean;
  hasSecondFactor?: boolean;
  modeMax?: LiveOrTest;
  authenticatedAt?: Date;
  authMethod?: AuthMethod;
  userId?: string;
}

export interface RequestOptions {
  headers?: Record<string, string>;
  ip?: string;
  raw?: Uint8Array;
}

export type Request = (
  principal: TestPrincipal | null,
  method: string,
  path: string,
  body?: unknown,
  options?: RequestOptions,
) => Promise<TestResponse>;

export interface RouteClient {
  app: App;
  request: Request;
}

export interface PreparedInstance {
  licenseId: string;
  epoch: number;
  jwk: CompositeJwk;
  signingKey: SigningKey;
}

export interface PreparedPrincipal {
  userId: string;
  productId: string | null;
  membershipId: string | null;
  resellerRole?: ResellerMemberRole;
  instance?: PreparedInstance;
}

export type PreparedPrincipals = ReadonlyMap<TestPrincipal, PreparedPrincipal>;

export interface TestUser {
  userId: string;
  membershipId: string;
  email: string;
  password: string;
  totpSecret: string | null;
}

export async function totpCode(secret: string, at: Date): Promise<string> {
  return createOTP(secret).hotp(totpStep(at));
}

export interface IsolationSeed {
  file: string;
  seed: (ctx: FixtureContext) => Promise<void>;
}

function createTestClock(): TestClock {
  let current = FIXED_NOW.getTime();
  return {
    now: () => new Date(current),
    set: (at) => {
      current = at.getTime();
    },
    advance: (milliseconds) => {
      current += milliseconds;
    },
  };
}

async function firstEvent(body: ReadableStream<Uint8Array>): Promise<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  while (!/(^|\n)data:[^\n]*\n\n/.test(text)) {
    const { value, done } = await reader.read();
    if (done) {
      return text;
    }
    text += decoder.decode(value, { stream: true });
  }
  await reader.cancel();
  return text;
}

async function readResponse(response: Response): Promise<TestResponse> {
  const stream = response.headers.get("content-type")?.startsWith("text/event-stream") ? response.body : null;
  const text = stream ? await firstEvent(stream) : await response.text();
  let json: unknown = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { status: response.status, text, json, headers: response.headers };
}

const ALL_SCOPES = Object.keys(SCOPES);

type TestDatabase = Awaited<ReturnType<typeof createTestDatabase>>;

function routesUnderRowLevelSecurity(deps: Deps, apiDb: Db): Deps {
  const scoped: Partial<Deps> = { db: apiDb, rowLevelSecurity: true };
  scoped.auth = createAuthRuntime({ ...deps, db: apiDb, rowLevelSecurity: true });
  return new Proxy(deps, {
    get: (target, key: keyof Deps) => (key in scoped ? scoped[key] : target[key]),
    ownKeys: (target) => [...new Set([...Reflect.ownKeys(target), ...Object.keys(scoped)])],
    getOwnPropertyDescriptor: (target, key) =>
      key in scoped
        ? { configurable: true, enumerable: true, writable: true, value: scoped[key as keyof Deps] }
        : Reflect.getOwnPropertyDescriptor(target, key),
  });
}

const UNGATED_INSTANCE_CHANNEL = [
  ["instanceChannel.inFlightPerProcess", 1_000],
  ["instanceChannel.queueMilliseconds", 10_000],
] as const;

export interface HarnessOptions {
  publicUrl?: string;
}

async function createHarness(
  database: TestDatabase,
  routeModules: readonly RouteModule[],
  kek: string = randomBytes(32).toString("base64"),
  poolSize = 20,
  options: HarnessOptions = {},
) {
  const publicUrl = options.publicUrl ?? PUBLIC_URL;
  const config = loadConfig({
    DATABASE_URL: database.url,
    MARQUEKEY_KEK: kek,
    MARQUEKEY_SESSION_SECRET: randomBytes(32).toString("hex"),
    MARQUEKEY_STORE_SECRET: randomBytes(32).toString("hex"),
    MARQUEKEY_PUBLIC_URL: publicUrl,
  });
  const pool = createDb(database.url, { max: poolSize });
  const clock = createTestClock();
  const requestLogs: RequestLogEntry[] = [];
  const exportDirectory = join(tmpdir(), `marquekey-exports-${database.name}`);
  const artifactDirectory = join(tmpdir(), `marquekey-artifacts-${database.name}`);
  const overrides = {
    now: clock.now,
    socketIp: () => TEST_IP,
    dns: { roots: [], endpoint: (address: string) => ({ host: address, port: 53 }), isAllowed: () => false },
    log: silentLog,
    stripe: new FakeStripe(),
    providers: new FakeProviders(),
    mail: new FakeMail(),
    requestLog: async (entry: RequestLogEntry) => {
      requestLogs.push(entry);
    },
    listen: pool.listen,
    exports: { directory: exportDirectory },
    artifacts: { directory: artifactDirectory },
  };
  const deps: Deps = createDeps(config, pool.db, overrides);
  await pool.db
    .insert(instanceSettings)
    .values(UNGATED_INSTANCE_CHANNEL.map(([key, value]) => ({ key, value })))
    .onConflictDoNothing();
  const apiPool = ROW_LEVEL_SECURITY ? createDb(database.url, { max: poolSize, role: API_ROLE }) : null;
  if (apiPool) {
    for (const statement of runtimeRoleStatements(null)) {
      await database.sql.unsafe(statement);
    }
    await enableRowLevelSecurity(database.sql);
  }
  const routeDeps: Deps = apiPool ? routesUnderRowLevelSecurity(deps, apiPool.db) : deps;

  async function resellerProduct(principal: TestPrincipal & { resellerId: string }) {
    const [existing] = await pool.db
      .select({ productId: resellers.productId })
      .from(resellers)
      .where(eq(resellers.id, principal.resellerId));
    if (existing) {
      return existing.productId;
    }
    const ctx = createFixtureContext(database.sql, {
      seed: `harness:reseller:${principal.resellerId}`,
      tenant: { vendorId: principal.vendorId, mode: principal.mode, resellerId: principal.resellerId },
    });
    const { vendorId, productId, mode } = ctx.tenant;
    await pool.db.insert(products).values({
      id: productId,
      vendorId,
      slug: productId.toLowerCase().replace("_", "-"),
      name: "Harness Product",
      defaultLocale: "en",
    });
    await pool.db.insert(productModes).values({ vendorId, productId, mode });
    await makeReseller(ctx);
    return productId;
  }

  async function apiKeyHeaders(
    principal: TestPrincipal,
    { userId, productId }: PreparedPrincipal,
  ): Promise<Record<string, string>> {
    const prefix = principal.mode === "live" ? "mk_sk_live_" : "mk_sk_test_";
    const secret = generateSecret(prefix);
    const restricted = productId ? [productId] : principal.productIds;
    const keyId = newId("key_", clock.now());
    await pool.db.insert(apiKeys).values({
      id: keyId,
      vendorId: principal.vendorId,
      mode: principal.mode,
      resellerId: principal.resellerId,
      resellerProductId: productId,
      productIds: restricted ? [...restricted] : null,
      name: "harness",
      keyHash: hashSecret(secret),
      keyPrefix: secret.slice(0, prefix.length + 4),
      scopes: [...(principal.scopes ?? ALL_SCOPES)],
      createdBy: principal.resellerId ? null : userId,
      resellerCreatorId: principal.resellerId ? userId : null,
      createdAt: clock.now(),
    });
    for (const keyGrant of principal.keyGrants ?? []) {
      await pool.db.insert(productRoleGrants).values({
        id: newId("prg_", clock.now()),
        vendorId: principal.vendorId,
        productId: keyGrant.productId,
        subjectKind: "api_key",
        subjectId: keyId,
        role: keyGrant.role,
        createdBy: userId,
        createdAt: clock.now(),
      });
    }
    return { authorization: `Bearer ${secret}` };
  }

  const kindOf = (principal: TestPrincipal) => principal.credential ?? (principal.resellerId ? "api_key" : "cookie");

  async function preparePrincipal(principal: TestPrincipal): Promise<PreparedPrincipal> {
    await pool.db
      .insert(vendors)
      .values({
        id: principal.vendorId,
        name: "Harness Vendor",
        slug: principal.vendorId.toLowerCase().replace("_", "-"),
      })
      .onConflictDoNothing();
    if (principal.resellerId && kindOf(principal) !== "instance") {
      const productId = await resellerProduct({ ...principal, resellerId: principal.resellerId });
      const resellerRole = principal.resellerRole ?? "reseller_admin";
      const member = principal.userId
        ? { userId: principal.userId }
        : await ensureResellerMember(database.sql, {
            vendorId: principal.vendorId,
            resellerId: principal.resellerId,
            role: resellerRole,
          });
      return { userId: member.userId, productId, membershipId: null, resellerRole };
    }
    const member = principal.userId
      ? { userId: principal.userId, membershipId: null }
      : await ensureTenantMember(database.sql, {
          vendorId: principal.vendorId,
          role: principal.role ?? "owner",
          isInstanceOperator: principal.isOperator,
        });
    const prepared = { userId: member.userId, productId: null, membershipId: member.membershipId };
    return kindOf(principal) === "instance" ? { ...prepared, instance: await prepareInstance(principal) } : prepared;
  }

  let instances = 0;
  async function prepareInstance(principal: TestPrincipal): Promise<PreparedInstance> {
    instances += 1;
    const ctx = await seedSharedProduct(
      createFixtureContext(database.sql, {
        seed: `harness:instance:${principal.vendorId}:${principal.mode}:${instances}`,
        tenant: { vendorId: principal.vendorId, mode: principal.mode, resellerId: principal.resellerId },
      }),
    );
    const plan = await makePlan(ctx, principal.isFloatingInstance ? { licensingModel: "floating" } : {});
    const customer = await makeCustomer(ctx);
    const license = await makeLicense(ctx, { plan, customer });
    const key = await generateKeyPair();
    const now = clock.now();
    const activation = await makeActivation(ctx, {
      license,
      instanceJkt: await thumbprint(new Uint8Array(Buffer.from(key.jwk.pub, "base64url"))),
      instancePublicKey: key.jwk.pub,
      epoch: 0,
      ...(principal.isActiveInstance ? { status: "active" } : { status: "deactivated", deactivatedAt: now }),
    });
    if (principal.isFloatingInstance) {
      await makeFloatingLease(ctx, { license, activation });
    }
    return { licenseId: license.id, epoch: 0, jwk: key.jwk, signingKey: key.signingKey };
  }

  async function instanceHeaders(
    principal: TestPrincipal,
    prepared: PreparedPrincipals,
    request: { method: string; path: string; body: string | undefined },
  ): Promise<Record<string, string>> {
    const instance = (prepared.get(principal) ?? (await preparePrincipal(principal))).instance;
    if (!instance) {
      throw new Error("an instance principal was prepared without its instance");
    }
    return signInstanceRequest({
      method: request.method,
      url: `${publicUrl}${request.path}`,
      ...(request.body === undefined ? {} : { body: request.body }),
      license: instance.licenseId,
      epoch: instance.epoch,
      jwk: instance.jwk,
      privateKey: instance.signingKey,
      now: numericDate(clock.now()),
    });
  }

  async function restoreMembership(
    principal: TestPrincipal,
    { userId, membershipId, resellerRole }: PreparedPrincipal,
  ) {
    if (principal.resellerId && resellerRole) {
      if (principal.userId) {
        return;
      }
      await ensureResellerMember(database.sql, {
        vendorId: principal.vendorId,
        resellerId: principal.resellerId,
        role: resellerRole,
      });
      return;
    }
    if (membershipId === null) {
      return;
    }
    const role = principal.role ?? "owner";
    await pool.db
      .insert(memberships)
      .values({ id: membershipId, vendorId: principal.vendorId, userId, role })
      .onConflictDoUpdate({ target: [memberships.vendorId, memberships.userId], set: { role } });
  }

  async function issueCredential(
    principal: TestPrincipal,
    prepared: PreparedPrincipal,
  ): Promise<Record<string, string>> {
    const now = clock.now();
    const kind = kindOf(principal);
    if (kind === "api_key") {
      return apiKeyHeaders(principal, prepared);
    }
    const authenticatedAt = principal.authenticatedAt ?? now;
    const row = {
      id: newId("ses_", now),
      userId: prepared.userId,
      vendorId: principal.vendorId,
      expiresAt: addHours(now, 1),
      authMethod: principal.authMethod ?? ("password" as const),
      secondFactorAt: principal.hasSecondFactor === false ? null : authenticatedAt,
      authenticatedAt,
      lastActiveAt: now,
      createdAt: now,
      updatedAt: now,
    };
    if (kind === "cli") {
      const token = generateSecret("mk_cs_");
      await pool.db.insert(sessions).values({
        ...row,
        token: randomBytes(24).toString("base64url"),
        kind: "cli",
        cliTokenHash: hashSecret(token),
        modeMax: principal.modeMax ?? (principal.mode === "live" ? "live" : "test"),
      });
      return { authorization: `Bearer ${token}`, "marquekey-mode": principal.mode };
    }
    const token = randomBytes(24).toString("base64url");
    await pool.db.insert(sessions).values({ ...row, token, kind: "web" });
    return {
      cookie: `${SESSION_COOKIE}=${encodeURIComponent(signSessionToken(config.MARQUEKEY_SESSION_SECRET, token))}`,
      origin: publicUrl,
      "marquekey-mode": principal.mode,
    };
  }

  async function credentialHeaders(principal: TestPrincipal): Promise<Record<string, string>> {
    return issueCredential(principal, await preparePrincipal(principal));
  }

  async function headersOf(principal: TestPrincipal | null, prepared: PreparedPrincipals) {
    if (!principal) {
      return {};
    }
    const known = prepared.get(principal);
    if (!known) {
      return credentialHeaders(principal);
    }
    await restoreMembership(principal, known);
    return issueCredential(principal, known);
  }

  function withRoutes(
    modules: readonly RouteModule[],
    authz: AuthzMatrix = AUTHZ_MATRIX,
    appDeps: Deps = routeDeps,
    prepared: PreparedPrincipals = new Map(),
  ): RouteClient {
    const app: App = createApp(appDeps, modules, authz);
    const request: Request = async (principal, method, path, body, options = {}) => {
      const text = body === undefined ? undefined : JSON.stringify(body);
      const credential =
        principal?.credential === "instance"
          ? await instanceHeaders(principal, prepared, { method, path, body: text })
          : await headersOf(principal, prepared);
      const headers: Record<string, string> = {
        [CLIENT_IP_HEADER]: options.ip ?? TEST_IP,
        ...credential,
        ...options.headers,
      };
      if (body !== undefined) {
        headers["content-type"] = "application/json";
      }
      if (options.raw !== undefined) {
        headers["content-type"] = "application/octet-stream";
      }
      const target = path.startsWith("/") ? `${publicUrl}${path}` : path;
      const response = await app.request(target, {
        method,
        headers,
        body: options.raw === undefined ? text : (options.raw as BodyInit),
      });
      return readResponse(response);
    };
    return { app, request };
  }

  async function createUser(input: {
    vendorId: string;
    role: Role;
    withTotp?: boolean;
    isOperator?: boolean;
  }): Promise<TestUser> {
    const now = clock.now();
    await pool.db
      .insert(vendors)
      .values({ id: input.vendorId, name: "Harness Vendor", slug: input.vendorId.toLowerCase().replace("_", "-") })
      .onConflictDoNothing();
    const userId = newId("usr_", now);
    const email = `${userId.slice(-12).toLowerCase()}@people.test`;
    const password = randomBytes(18).toString("base64url");
    const totpSecret = input.withTotp ? randomBytes(20).toString("hex") : null;
    await pool.db.insert(users).values({
      id: userId,
      name: "Person",
      email,
      emailVerified: true,
      twoFactorEnabled: Boolean(totpSecret),
      isInstanceOperator: input.isOperator ?? false,
    });
    await pool.db.insert(accounts).values({
      id: newId("lgn_", now),
      accountId: userId,
      providerId: "credential",
      userId,
      password: await hashPassword(password),
    });
    const membershipId = newId("mem_", now);
    await pool.db.insert(memberships).values({ id: membershipId, vendorId: input.vendorId, userId, role: input.role });
    if (totpSecret) {
      await pool.db.insert(twoFactors).values({
        id: newId("tfa_", now),
        userId,
        secret: await symmetricEncrypt({ key: config.MARQUEKEY_SESSION_SECRET, data: totpSecret }),
        backupCodes: await recoveryCodeStorage(deps).encrypt(JSON.stringify(["recovery01"])),
        verified: true,
      });
    }
    return { userId, membershipId, email, password, totpSecret };
  }

  function principal(extra: Partial<TestPrincipal> = {}): TestPrincipal {
    return { vendorId: newId("ven_", clock.now()), mode: "test", resellerId: null, ...extra };
  }

  let signIns = 0;
  async function signIn(app: App, user: Pick<TestUser, "email" | "password">) {
    signIns += 1;
    const browser = new TestBrowser(app, `198.18.${Math.floor(signIns / 250) % 250}.${(signIns % 250) + 1}`);
    const response = await browser.request("POST", "/v1/auth/sign-in/email", {
      email: user.email,
      password: user.password,
    });
    return { browser, response };
  }

  const sealForFixtures: FixtureSealer = (sql, vendorId, plaintext, aad) =>
    deps.secrets.seal(drizzle(sql), { vendorId }, plaintext, aad);

  function withKek(otherKek: string) {
    const { MARQUEKEY_KEK_PREVIOUS: _previous, ...current } = config;
    const otherConfig = { ...current, MARQUEKEY_KEK: otherKek };
    const otherDeps = createDeps(otherConfig, pool.db, { now: clock.now, socketIp: () => TEST_IP, log: silentLog });
    return { deps: otherDeps, ...withRoutes(routeModules, AUTHZ_MATRIX, otherDeps) };
  }

  const routes = withRoutes(routeModules);
  return {
    sealForFixtures,
    withKek,
    ...routes,
    withRoutes,
    createUser,
    principal,
    signIn: (user: Pick<TestUser, "email" | "password">) => signIn(routes.app, user),
    deps,
    apiDeps: routeDeps,
    requestLogs,
    config,
    db: pool.db,
    sql: database.sql,
    clock,
    credentialHeaders,
    preparePrincipal,
    async close() {
      await apiPool?.close();
      await pool.close();
      await database.drop();
      await rm(exportDirectory, { recursive: true, force: true });
      await rm(artifactDirectory, { recursive: true, force: true });
    },
  };
}

export type Harness = Awaited<ReturnType<typeof createHarness>>;

const CLEANUP_TIMEOUT_MS = 120_000;

function trackedDatabases() {
  const creations: Promise<TestDatabase>[] = [];
  return {
    create(label: string, options?: { template?: string }): Promise<TestDatabase> {
      const creation = createTestDatabase(label, options);
      creations.push(creation);
      return creation;
    },
    async dropAll(): Promise<void> {
      const settled = await Promise.allSettled(creations);
      await Promise.allSettled(
        settled.map((result) => (result.status === "fulfilled" ? result.value.drop() : undefined)),
      );
    },
  };
}

export async function openHarness(
  label: string,
  routeModules: readonly RouteModule[] = ROUTE_MODULES,
  options: { poolSize?: number } = {},
) {
  const database = await createTestDatabase(label);
  return harnessOver(database, routeModules, () => migrateForTests(database.url), undefined, options.poolSize);
}

export function useHarness(
  label: string,
  routeModules: readonly RouteModule[] = ROUTE_MODULES,
  options: HarnessOptions = {},
): Harness {
  const harness = {} as Harness;
  const databases = trackedDatabases();
  beforeAll(async () => {
    const database = await databases.create(label);
    Object.assign(
      harness,
      await harnessOver(database, routeModules, () => migrateForTests(database.url), undefined, undefined, options),
    );
  });
  beforeEach(() => {
    harness.clock.set(FIXED_NOW);
  });
  afterAll(async () => {
    await Promise.allSettled([harness.close?.()]);
    await databases.dropAll();
  }, CLEANUP_TIMEOUT_MS);
  return harness;
}

async function harnessOver(
  database: TestDatabase,
  routeModules: readonly RouteModule[],
  setUp: () => Promise<unknown> = async () => {},
  kek?: string,
  poolSize?: number,
  options: HarnessOptions = {},
): Promise<Harness> {
  try {
    await setUp();
    return await createHarness(database, routeModules, kek, poolSize, options);
  } catch (error) {
    await database.drop();
    throw error;
  }
}

export function useHarnesses(label: string, count: number, prepare: (db: Db) => Promise<unknown>): Harness[] {
  const harnesses = Array.from({ length: count }, () => ({}) as Harness);
  const kek = randomBytes(32).toString("base64");
  const databases = trackedDatabases();
  beforeAll(async () => {
    const template = await databases.create(label);
    await migrateForTests(template.url);
    const pool = createDb(template.url, { max: 1 });
    try {
      await prepare(pool.db);
    } finally {
      await pool.close();
    }
    const source = template.name;
    await Promise.all(
      harnesses.map(async (harness) =>
        Object.assign(
          harness,
          await harnessOver(await databases.create(label, { template: source }), [], undefined, kek),
        ),
      ),
    );
  });
  beforeEach(() => {
    for (const harness of harnesses) {
      harness.clock.set(FIXED_NOW);
    }
  });
  afterAll(async () => {
    await Promise.allSettled(harnesses.map((harness) => harness.close?.()));
    await databases.dropAll();
  }, CLEANUP_TIMEOUT_MS);
  return harnesses;
}

export class TestBrowser {
  private readonly cookies = new Map<string, string>();
  private readonly app: App;
  private readonly ip: string;

  constructor(app: App, ip = TEST_IP) {
    this.app = app;
    this.ip = ip;
  }

  cookie(name: string): string | undefined {
    return this.cookies.get(name);
  }

  async request(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
    const cookie = [...this.cookies].map(([name, value]) => `${name}=${value}`).join("; ");
    const response = await this.app.request(path, {
      method,
      headers: {
        origin: PUBLIC_URL,
        [CLIENT_IP_HEADER]: this.ip,
        ...(cookie && { cookie }),
        ...(body !== undefined && { "content-type": "application/json" }),
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    for (const setCookie of response.headers.getSetCookie()) {
      const [pair = ""] = setCookie.split(";");
      const separator = pair.indexOf("=");
      const name = pair.slice(0, separator);
      const value = pair.slice(separator + 1);
      const isExpired = /max-age=0/i.test(setCookie) || value === "";
      if (isExpired) {
        this.cookies.delete(name);
      } else {
        this.cookies.set(name, value);
      }
    }
    return readResponse(response);
  }
}

function isSeed(value: unknown): value is IsolationSeed["seed"] {
  return typeof value === "function";
}

export async function discoverIsolationSeeds(root: URL = SOURCE_ROOT): Promise<IsolationSeed[]> {
  const found = await discoverExport(root, ".isolation.ts", "seed", isSeed);
  return found.map(({ file, value }) => ({ file, seed: value }));
}

export async function runIsolationSeeds(
  sql: FixtureContext["sql"],
  seeds: readonly IsolationSeed[],
  tenants: readonly { label: string; tenant: Partial<Tenant> }[],
  sealer?: FixtureSealer,
) {
  for (const { file, seed } of seeds) {
    for (const { label, tenant } of tenants) {
      try {
        const options = { seed: `isolation:${file}:${label}`, tenant, ...(sealer ? { sealer } : {}) };
        await inCommit(sql, (tx) => seed(createFixtureContext(tx, options)));
      } catch (error) {
        throw new Error(`the isolation seed ${file} failed for ${label}`, { cause: error });
      }
    }
  }
}

export async function runConcurrently<T>(n: number, fn: (index: number) => Promise<T>) {
  let release: () => void = () => {};
  const start = new Promise<void>((resolve) => {
    release = resolve;
  });
  const runs = Array.from({ length: n }, (_, index) => start.then(() => fn(index)));
  release();
  return Promise.allSettled(runs);
}
