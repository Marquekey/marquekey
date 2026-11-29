import { afterAll, expect, test } from "bun:test";
import { SECRET_COLUMNS } from "@marquekey/db";
import { users } from "@marquekey/db/users";
import { eq, sql } from "drizzle-orm";
import { seedProfile } from "../profiles/profiles.service.ts";
import { createSocialLab } from "../social-providers/social-providers.test-lab.ts";
import { withRoot } from "../trust/testing/trust.fixtures.ts";
import { TestBrowser, type TestPrincipal, totpCode, useHarness } from "./testing.ts";

const harness = useHarness("crypto_columns");
const socialLab = await createSocialLab();
const realFetch = globalThis.fetch;
globalThis.fetch = socialLab.routeProviderHosts(realFetch);
afterAll(() => {
  globalThis.fetch = realFetch;
});

const SEALED = /^v2\.[1-9][0-9]*\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;
const WRAPPED = /^v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;
const KEK_WRAPPED_COLUMNS = new Set(["vendor_kek.wrapped_dek", "instance_kek.wrapped_dek"]);
const COMPOSITE_PUBLIC_KEY_BYTES = 1952 + 32;
const PUBLIC_KEY_COLUMN = /(^|_)public_key$/;
const THIRD_PARTY_PUBLIC_KEYS = new Set(["passkeys.public_key"]);

function totpSecretOf(totpUri: string) {
  const base32 = new URL(totpUri).searchParams.get("secret") ?? "";
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = "";
  for (const char of base32.replace(/=+$/, "")) {
    bits += alphabet.indexOf(char).toString(2).padStart(5, "0");
  }
  const bytes = bits.match(/.{8}/g) ?? [];
  return Buffer.from(bytes.map((byte) => Number.parseInt(byte, 2))).toString("utf8");
}

function rows<T>(result: Iterable<T>): T[] {
  return [...result];
}

async function enableTwoFactor(owner: TestPrincipal) {
  harness.clock.set(new Date());
  const user = await harness.createUser({ vendorId: owner.vendorId, role: "owner" });
  const { browser } = await harness.signIn(user);
  const enabled = await browser.request("POST", "/v1/auth/two-factor/enable", { password: user.password });
  expect(enabled.status, enabled.text).toBe(200);
  const secret = totpSecretOf((enabled.json as { totpURI: string }).totpURI);
  const verified = await browser.request("POST", "/v1/auth/two-factor/verify-totp", {
    code: await totpCode(secret, harness.clock.now()),
  });
  expect(verified.status, verified.text).toBe(200);
  return user;
}

async function socialSignUp(operator: TestPrincipal) {
  const saved = await harness.request(operator, "PUT", "/v1/social-providers/github", {
    clientId: "lab-github",
    clientSecret: "github-secret-of-the-lab",
  });
  expect(saved.status, saved.text).toBe(200);
  const browser = new TestBrowser(harness.app, "203.0.113.77");
  const started = await browser.request("POST", "/v1/auth/sign-in/social", {
    provider: "github",
    callbackURL: "/dashboard/security-setup",
    errorCallbackURL: "/dashboard/login",
    additionalData: { vendorName: "Columns Labs" },
  });
  expect(started.status, started.text).toBe(200);
  const callback = new URL(
    await socialLab.authorize((started.json as { url: string }).url, {
      email: "social-columns@example.test",
      name: "Social Columns",
      isEmailVerified: true,
    }),
  );
  const finished = await browser.request("GET", `${callback.pathname}${callback.search}`);
  expect(finished.status, finished.text).toBe(302);
}

test("after a product root, a webhook, a chat integration, 2FA with recovery codes and a social sign-up, every *_enc column and two_factors.backup_codes is a SecretBox envelope or null", async () => {
  await seedProfile(harness.deps, "cloud");
  const setup = await withRoot(harness);
  const hook = await harness.request(setup.owner, "POST", "/v1/webhooks", {
    url: "https://93.184.216.34/columns",
    events: ["license.created"],
  });
  expect(hook.status, hook.text).toBe(201);
  const chat = await harness.request(setup.owner, "POST", "/v1/chat-integrations", {
    provider: "slack",
    name: "Columns chat",
    url: "https://hooks.slack.com/services/T000/B000/COLUMNSCHATTOKEN",
    eventTypes: ["order.mismatch"],
  });
  expect(chat.status, chat.text).toBe(201);
  const person = await enableTwoFactor(setup.owner);
  await socialSignUp({ ...harness.principal(), isOperator: true });

  const columns = rows(
    await harness.db.execute<{ table_name: string; column_name: string }>(sql`
      select table_name, column_name from information_schema.columns
      where table_schema = 'public' order by table_name, column_name`),
  ).map(({ table_name, column_name }) => `${table_name}.${column_name}`);
  const encrypted = Object.entries(SECRET_COLUMNS)
    .filter(([, kind]) => kind === "encrypted")
    .map(([column]) => column);
  const secretColumns = [...new Set([...columns.filter((column) => column.endsWith("_enc")), ...encrypted])];
  expect(secretColumns.sort()).toEqual([...encrypted].sort());
  expect(secretColumns).toContain("two_factors.backup_codes");
  expect(secretColumns).not.toContain("two_factors.secret");

  const stored = new Set<string>();
  const offenders: string[] = [];
  for (const column of secretColumns) {
    const [table = "", name = ""] = column.split(".");
    const values = rows(
      await harness.db.execute<{ value: string }>(
        sql.raw(`select "${name}"::text as value from "${table}" where "${name}" is not null`),
      ),
    );
    const envelope = KEK_WRAPPED_COLUMNS.has(column) ? WRAPPED : SEALED;
    for (const { value } of values) {
      stored.add(column);
      if (!envelope.test(value)) {
        offenders.push(column);
      }
    }
  }
  expect([...new Set(offenders)]).toEqual([]);
  for (const expected of [
    "two_factors.backup_codes",
    "roots.private_key_enc",
    "issuer_keys.private_key_enc",
    "webhooks.secret_enc",
    "chat_integrations.url_enc",
    "social_providers.client_secret_enc",
    "instance_kek.wrapped_dek",
    "vendor_kek.wrapped_dek",
  ]) {
    expect(stored.has(expected), `${expected} holds an envelope in this scenario`).toBe(true);
  }

  const [user] = await harness.db.select({ id: users.id }).from(users).where(eq(users.email, person.email));
  const [totp] = rows(
    await harness.db.execute<{ secret: string }>(sql`select secret from two_factors where user_id = ${user?.id ?? ""}`),
  );
  expect(totp?.secret).toBeString();
  expect(SEALED.test(totp?.secret ?? "")).toBe(false);

  const [tokens] = rows(
    await harness.db.execute<{ social: string; stored: string }>(sql`
      select count(*) filter (where provider_id = 'github') as social,
        count(*) filter (where access_token is not null or refresh_token is not null or id_token is not null) as stored
      from accounts`),
  );
  expect(tokens).toEqual({ social: "1", stored: "0" });
});

test("every public key column holds a composite key behind its format check, and the root of a new product is composite", async () => {
  const keyColumns = rows(
    await harness.db.execute<{ table_name: string; column_name: string }>(sql`
      select table_name, column_name from information_schema.columns
      where table_schema = 'public' order by table_name, column_name`),
  )
    .filter(({ column_name }) => PUBLIC_KEY_COLUMN.test(column_name))
    .map(({ table_name, column_name }) => `${table_name}.${column_name}`)
    .filter((column) => !THIRD_PARTY_PUBLIC_KEYS.has(column));
  expect(keyColumns).toEqual(
    expect.arrayContaining([
      "activations.instance_public_key",
      "trials.instance_public_key",
      "roots.public_key",
      "issuer_keys.public_key",
      "relays.public_key",
      "kms_keys.public_key",
      "reseller_issuers.public_key",
      "distribution_issuers.public_key",
    ]),
  );
  const checks = rows(
    await harness.db.execute<{ name: string; definition: string }>(sql`
      select conrelid::regclass::text || '.' || conname as name, pg_get_constraintdef(oid) as definition
      from pg_constraint where contype = 'c' and connamespace = 'public'::regnamespace`),
  );
  const unchecked = keyColumns.filter((column) => {
    const [table = "", name = ""] = column.split(".");
    const check = checks.find((candidate) => candidate.name === `${table}.${table}_${name}_format`);
    return !check || !/char_length/.test(check.definition) || !/A-Za-z0-9_-/.test(check.definition);
  });
  expect(unchecked).toEqual([]);

  const setup = await withRoot(harness);
  const key = setup.publicKey.replace(/^mk_pub_test_/, "");
  expect(setup.publicKey.startsWith("mk_pub_test_")).toBe(true);
  expect(Buffer.from(key, "base64url").length).toBe(COMPOSITE_PUBLIC_KEY_BYTES);
});
