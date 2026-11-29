import { createHash, createHmac, pbkdf2Sync, randomBytes } from "node:crypto";
import { firstHostUrl, withConnection } from "@marquekey/db/client";
import { runMigrations } from "@marquekey/db/migrate";
import {
  API_ROLE,
  enableRowLevelSecurity,
  runtimeRoleStatements,
  VENDOR_SETTING,
  vendorScopedDb,
  WORKER_ROLE,
} from "@marquekey/db/rls";
import { sql } from "drizzle-orm";
import { PgTransaction } from "drizzle-orm/pg-core";
import { drizzle } from "drizzle-orm/postgres-js";
import type { Config } from "./config.ts";
import type { BaseDeps, Deps } from "./context.ts";
import { instanceSetting } from "./settings.ts";

export function ownerUrl(config: Config): string {
  return config.DATABASE_MIGRATION_URL ?? config.DATABASE_URL;
}

function loginOf(url: string): string {
  return decodeURIComponent(new URL(firstHostUrl(url)).username);
}

function passwordOf(url: string): string {
  return decodeURIComponent(new URL(firstHostUrl(url)).password);
}

export function runtimeLogin(config: Config): string | null {
  if (config.DATABASE_MIGRATION_URL === undefined) {
    return null;
  }
  const login = loginOf(config.DATABASE_URL);
  return login === loginOf(config.DATABASE_MIGRATION_URL) ? null : login;
}

export function databaseRoleStatements(config: Config): string[] {
  return runtimeRoleStatements(runtimeLogin(config));
}

const SCRAM_ITERATIONS = 4096;
const SCRAM_SALT_BYTES = 16;
const ROLES_LOCK = 801_108;

type OwnerClient = Parameters<Parameters<typeof withConnection>[1]>[0];

export function scramVerifier(password: string, salt: Buffer = randomBytes(SCRAM_SALT_BYTES)): string {
  const salted = pbkdf2Sync(password.normalize("NFKC"), salt, SCRAM_ITERATIONS, 32, "sha256");
  const clientKey = createHmac("sha256", salted).update("Client Key").digest();
  const storedKey = createHash("sha256").update(clientKey).digest();
  const serverKey = createHmac("sha256", salted).update("Server Key").digest();
  return `SCRAM-SHA-256$${SCRAM_ITERATIONS}:${salt.toString("base64")}$${storedKey.toString("base64")}:${serverKey.toString("base64")}`;
}

const literal = (value: string) => `'${value.replaceAll("'", "''")}'`;
const ident = (value: string) => `"${value.replaceAll('"', '""')}"`;

export function runtimeLoginStatements(config: Config): string[] {
  const login = runtimeLogin(config);
  if (login === null) {
    return [];
  }
  const password = passwordOf(config.DATABASE_URL);
  const credential = password === "" ? "" : ` password ${literal(scramVerifier(password))}`;
  const statements = [
    `do $mk$ begin
  if not exists (select from pg_roles where rolname = ${literal(login)}) then
    create role ${ident(login)} login nosuperuser nocreatedb nocreaterole noreplication nobypassrls inherit${credential};
  end if;
exception when duplicate_object or unique_violation then null;
end $mk$`,
  ];
  if (credential !== "") {
    statements.push(`do $mk$ begin
  alter role ${ident(login)}${credential};
exception when insufficient_privilege then null;
end $mk$`);
  }
  return [
    ...statements,
    `do $mk$ begin
  execute format('grant connect on database %I to %I', current_database(), ${literal(login)});
exception when insufficient_privilege then null;
end $mk$`,
    ...runtimeRoleStatements(null),
    `do $mk$ begin
  grant ${ident(API_ROLE)}, ${ident(WORKER_ROLE)} to ${ident(login)};
exception when insufficient_privilege then null;
end $mk$`,
  ];
}

export async function prepareRuntimeLogin(client: OwnerClient, config: Config): Promise<void> {
  const statements = runtimeLoginStatements(config);
  if (statements.length === 0) {
    return;
  }
  await client.begin(async (tx) => {
    await tx`select pg_advisory_xact_lock(${ROLES_LOCK})`;
    for (const statement of statements) {
      await tx.unsafe(statement);
    }
  });
}

export function ownerDb(deps: Pick<Deps, "db" | "owner">): Deps["db"] {
  return deps.owner ?? deps.db;
}

export async function prepareDatabase(config: Config): Promise<{ rowLevelSecurity: boolean }> {
  const owner = ownerUrl(config);
  await runMigrations(owner);
  return withConnection(owner, async (client) => {
    await prepareRuntimeLogin(client, config);
    if ((await instanceSetting(drizzle(client), "instance.profile")) !== "cloud") {
      return { rowLevelSecurity: false };
    }
    if (config.DATABASE_MIGRATION_URL === undefined || runtimeLogin(config) === null) {
      throw new Error(
        "the cloud profile needs DATABASE_MIGRATION_URL with the owner of the tables and a DATABASE_URL of another role",
      );
    }
    await enableRowLevelSecurity(client);
    return { rowLevelSecurity: true };
  });
}

export async function withVendor<D extends BaseDeps>(deps: D, vendorId: string): Promise<D> {
  if (!deps.rowLevelSecurity) {
    return deps;
  }
  if (deps.db instanceof PgTransaction) {
    await deps.db.execute(sql`select set_config(${VENDOR_SETTING}, ${vendorId}, true)`);
    return deps;
  }
  return { ...deps, db: vendorScopedDb(deps.db, vendorId) };
}
