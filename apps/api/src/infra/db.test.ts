import { expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { singleConnection } from "@marquekey/db/client";
import { API_ROLE, RLS_TABLES, WORKER_ROLE } from "@marquekey/db/rls";
import { instanceSettings } from "@marquekey/db/settings";
import { eq } from "drizzle-orm";
import { prepareDatabase, prepareRuntimeLogin, runtimeLogin } from "./db.ts";
import { testWithoutRowLevelSecurity, useHarness } from "./testing.ts";

const harness = useHarness("infra_db");

const withUrls = (databaseUrl: string, migrationUrl?: string) => ({
  ...harness.config,
  DATABASE_URL: databaseUrl,
  DATABASE_MIGRATION_URL: migrationUrl,
});

async function enabledTables() {
  const rows = await harness.sql<{ name: string }[]>`
    select relname as name from pg_class
    where relrowsecurity and relnamespace = 'public'::regnamespace and relkind in ('r', 'p')`;
  return rows.map((row) => row.name).sort();
}

async function cloudProfile() {
  await harness.db
    .insert(instanceSettings)
    .values({ key: "instance.profile", value: "cloud", updatedAt: harness.clock.now() })
    .onConflictDoUpdate({ target: instanceSettings.key, set: { value: "cloud" } });
}

function asLogin(url: string, login: string) {
  const other = new URL(url);
  other.username = login;
  return other.toString();
}

test("the runtime login is the role of DATABASE_URL only when the migrations run with another one", () => {
  const owner = harness.config.DATABASE_URL;
  expect(runtimeLogin(withUrls(owner))).toBeNull();
  expect(runtimeLogin(withUrls(owner, owner))).toBeNull();
  expect(runtimeLogin(withUrls(asLogin(owner, "marquekey_app"), owner))).toBe("marquekey_app");
});

test("the runtime login also reads a DATABASE_URL with several hosts", () => {
  const several = (login: string) =>
    `postgres://${login}:s3cret@db-a:5432,db-b:5433/marquekey?target_session_attrs=read-write`;
  expect(runtimeLogin(withUrls(several("marquekey_app"), several("owner")))).toBe("marquekey_app");
  expect(runtimeLogin(withUrls(several("owner"), several("owner")))).toBeNull();
});

testWithoutRowLevelSecurity(
  "a self-hosted instance migrates with DATABASE_URL and leaves row level security off",
  async () => {
    expect(await prepareDatabase(withUrls(harness.config.DATABASE_URL))).toEqual({ rowLevelSecurity: false });
    expect(await enabledTables()).toEqual([]);
  },
);

testWithoutRowLevelSecurity(
  "the cloud profile refuses to start without a migration role apart from the runtime role",
  async () => {
    await cloudProfile();
    const owner = harness.config.DATABASE_URL;
    await expect(prepareDatabase(withUrls(owner))).rejects.toThrow("DATABASE_MIGRATION_URL");
    await expect(prepareDatabase(withUrls(owner, owner))).rejects.toThrow("DATABASE_MIGRATION_URL");
    expect(await enabledTables()).toEqual([]);
  },
);

test("the cloud profile migrates with the owner and enables row level security on RLS_TABLES at every start", async () => {
  await cloudProfile();
  const config = withUrls(asLogin(harness.config.DATABASE_URL, "marquekey_app"), harness.config.DATABASE_URL);
  expect(await prepareDatabase(config)).toEqual({ rowLevelSecurity: true });
  expect(await prepareDatabase(config)).toEqual({ rowLevelSecurity: true });
  expect(await enabledTables()).toEqual([...RLS_TABLES].sort());
});

test("a cloud start over tables that already have row level security takes no lock, even while a backup reads them", async () => {
  await cloudProfile();
  const config = withUrls(asLogin(harness.config.DATABASE_URL, "marquekey_app"), harness.config.DATABASE_URL);
  await prepareDatabase(config);
  const backup = await harness.sql.reserve();
  const reader = singleConnection(harness.config.DATABASE_URL);
  try {
    await backup`begin isolation level repeatable read`;
    await backup`select count(*) from licenses`;
    const started = await Promise.race([
      prepareDatabase(config).then(() => "started"),
      new Promise((resolve) => setTimeout(() => resolve("blocked"), 3_000)),
    ]);
    expect(started).toBe("started");
    await reader`set statement_timeout = 1000`;
    expect(await reader`select count(*) from licenses`).toHaveLength(1);
  } finally {
    await backup`rollback`;
    backup.release();
    await reader.end({ timeout: 5 });
  }
});

test("a cloud start that has to enable row level security gives up on a held lock instead of queueing every read", async () => {
  await cloudProfile();
  const config = withUrls(asLogin(harness.config.DATABASE_URL, "marquekey_app"), harness.config.DATABASE_URL);
  await prepareDatabase(config);
  await harness.sql`alter table licenses disable row level security`;
  const backup = await harness.sql.reserve();
  try {
    await backup`begin isolation level repeatable read`;
    await backup`select count(*) from licenses`;
    const outcome = await Promise.race([
      prepareDatabase(config).then(
        () => "started",
        (error: { code?: string }) => error.code,
      ),
      new Promise((resolve) => setTimeout(() => resolve("blocked"), 15_000)),
    ]);
    expect(outcome).toBe("55P03");
  } finally {
    await backup`rollback`;
    backup.release();
  }
  expect(await prepareDatabase(config)).toEqual({ rowLevelSecurity: true });
  expect(await enabledTables()).toEqual([...RLS_TABLES].sort());
}, 30_000);

function withLogin(login: string, password: string) {
  const runtime = new URL(harness.config.DATABASE_URL);
  runtime.username = login;
  runtime.password = password;
  return withUrls(runtime.toString(), harness.config.DATABASE_URL);
}

async function dropLogin(login: string) {
  await harness.sql.unsafe(`drop owned by "${login}"`);
  await harness.sql.unsafe(`drop role if exists "${login}"`);
}

testWithoutRowLevelSecurity(
  "a self-hosted start with a runtime login apart creates it without privileges of its own and gives it the runtime roles",
  async () => {
    const login = `app_${randomBytes(4).toString("hex")}`;
    const password = randomBytes(16).toString("hex");
    const config = withLogin(login, password);
    try {
      await harness.db.delete(instanceSettings).where(eq(instanceSettings.key, "instance.profile"));
      expect(await prepareDatabase(config)).toEqual({ rowLevelSecurity: false });
      expect(await prepareDatabase(config)).toEqual({ rowLevelSecurity: false });
      const [role] = await harness.sql<{ super: boolean; bypass: boolean; createrole: boolean; roles: string[] }[]>`
        select r.rolsuper as super, r.rolbypassrls as bypass, r.rolcreaterole as createrole,
               array(select g.rolname::text from pg_auth_members m join pg_roles g on g.oid = m.roleid
                      where m.member = r.oid order by 1) as roles
          from pg_roles r where r.rolname = ${login}`;
      expect(role).toEqual({ super: false, bypass: false, createrole: false, roles: [API_ROLE, WORKER_ROLE] });
      const runtime = singleConnection(config.DATABASE_URL);
      try {
        expect((await runtime<{ n: number }[]>`select count(*)::int as n from events`)[0]?.n).toBeGreaterThanOrEqual(0);
        const refused = await runtime
          .begin(async (tx) => {
            await tx`set local marquekey.retention = 'on'`;
            await tx`delete from events`;
          })
          .then(
            () => "deleted",
            (error: { code?: string }) => error.code,
          );
        expect(refused).toBe("42501");
        const disabled = await runtime`alter table events disable trigger events_append_only`.then(
          () => "disabled",
          (error: { code?: string }) => error.code,
        );
        expect(disabled).toBe("42501");
      } finally {
        await runtime.end({ timeout: 5 });
      }
    } finally {
      await dropLogin(login);
    }
  },
);

test("every start gives the runtime login the password of DATABASE_URL, as after a restore of an older backup", async () => {
  const login = `app_${randomBytes(4).toString("hex")}`;
  try {
    await prepareRuntimeLogin(harness.sql, withLogin(login, "first-password"));
    await prepareRuntimeLogin(harness.sql, withLogin(login, "second-password"));
    const second = singleConnection(withLogin(login, "second-password").DATABASE_URL);
    const first = singleConnection(withLogin(login, "first-password").DATABASE_URL);
    try {
      expect((await second<{ who: string }[]>`select current_user as who`)[0]?.who).toBe(login);
      expect(
        await first`select 1`.then(
          () => "connected",
          (error: { code?: string }) => error.code,
        ),
      ).toBe("28P01");
    } finally {
      await second.end({ timeout: 5 });
      await first.end({ timeout: 5 });
    }
  } finally {
    await dropLogin(login);
  }
});
