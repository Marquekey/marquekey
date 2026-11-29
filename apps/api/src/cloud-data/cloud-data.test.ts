import { expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SECRET_COLUMNS } from "@marquekey/db";
import { dataExports } from "@marquekey/db/cloud-data";
import { vendorSuspensions } from "@marquekey/db/cloud-vendors";
import { licenses } from "@marquekey/db/licenses";
import { instanceSettings } from "@marquekey/db/settings";
import { vendorTables } from "@marquekey/db/tables";
import { vendors } from "@marquekey/db/vendors";
import { generateX25519Identity, identityToRecipient } from "age-encryption";
import { eq, sql } from "drizzle-orm";
import { getTableConfig } from "drizzle-orm/pg-core";
import { SEALED_COLUMNS } from "../enterprise/cloud/kek/kek.columns.ts";
import { type Harness, useHarness } from "../infra/testing.ts";
import { type OpenedArchive, openArchive } from "./cloud-data.archive.ts";
import { runExportTick } from "./cloud-data.export.ts";
import { exportedTables, importPlans, NEVER_EXPORTED, NOT_IMPORTED, portableTables } from "./cloud-data.tables.ts";
import { useDataBucket } from "./testing/cloud-data.bucket.ts";
import { exportOf, keyPair, seededVendor, uploadExport, withStripeConnections } from "./testing/cloud-data.fixtures.ts";

const source = useHarness("cloud_data_source");
useDataBucket(source);
const target = useHarness("cloud_data_target");

async function opened(bytes: Uint8Array, identity: string): Promise<OpenedArchive & { work: string }> {
  const work = await mkdtemp(join(tmpdir(), "cloud-data-test-"));
  await writeFile(join(work, "export.age"), bytes);
  return { ...(await openArchive(join(work, "export.age"), { identity }, work, { maxBytes: 1024 ** 3 })), work };
}

async function rowsOf(archive: OpenedArchive, table: string) {
  const rows: Record<string, unknown>[] = [];
  for await (const line of archive.lines(table)) {
    rows.push(JSON.parse(line) as Record<string, unknown>);
  }
  return rows;
}

test("the export holds every table with vendor_id of the registry, and the import plan covers or excludes each one", async () => {
  const tables = await portableTables();
  const names = (await vendorTables()).map((table) => getTableConfig(table).name);
  expect(tables.map((table) => table.name)).toEqual(names);
  for (const name of [...Object.keys(NOT_IMPORTED), ...Object.keys(NEVER_EXPORTED)]) {
    expect(names).toContain(name);
  }
  const planned = importPlans(tables).map((plan) => plan.table.name);
  for (const table of exportedTables(tables)) {
    expect(planned.includes(table.name) || Object.hasOwn(NOT_IMPORTED, table.name)).toBe(true);
  }
  const position = new Map(planned.map((name, index) => [name, index]));
  for (const plan of importPlans(tables)) {
    for (const reference of plan.table.references) {
      const parent = position.get(reference.table);
      const isDeferred = reference.columns.every((column) => plan.deferredColumns.includes(column.name));
      if (parent !== undefined && reference.table !== plan.table.name && !isDeferred) {
        expect(parent).toBeLessThan(position.get(plan.table.name) ?? -1);
      }
    }
  }
});

test("no secret leaves in the export: no secret column, no sealed value and no session token", async () => {
  const owner = await seededVendor(source);
  const keys = await keyPair();
  const { bytes } = await exportOf(source, owner, keys.recipient);
  const archive = await opened(bytes, keys.identity);
  try {
    const names = (await vendorTables()).map((table) => getTableConfig(table).name);
    expect(Object.keys(archive.manifest.tables).sort()).toEqual(
      names.filter((name) => !Object.hasOwn(NEVER_EXPORTED, name)).sort(),
    );
    const sealed = new Set(SEALED_COLUMNS.map((column) => column.name));
    let total = 0;
    for (const table of Object.keys(archive.manifest.tables)) {
      for (const row of await rowsOf(archive, table)) {
        total += 1;
        expect(row.vendor_id).toBe(owner.vendorId);
        for (const [column, value] of Object.entries(row)) {
          const name = `${table}.${column}`;
          if (name !== "license_keys.key_hash") {
            expect(Object.hasOwn(SECRET_COLUMNS, name)).toBe(false);
          }
          expect(sealed.has(name)).toBe(false);
          expect(typeof value === "string" && /^v[12]\.\d+\./.test(value)).toBe(false);
        }
      }
    }
    expect(total).toBeGreaterThan(50);
    expect(archive.manifest.tables.license_keys?.rows).toBeGreaterThan(0);
    expect((await rowsOf(archive, "license_keys")).every((row) => typeof row.key_hash === "string")).toBe(true);
    expect(archive.manifest.tables.activations?.rows).toBeGreaterThan(0);
  } finally {
    await rm(archive.work, { recursive: true, force: true });
  }
});

test("the one-time material of logins in progress never leaves in the export", async () => {
  const owner = await seededVendor(source);
  const inProgress = await countsOf(source, owner.vendorId, ["sso_auth_requests", "cli_logins"]);
  expect(inProgress.sso_auth_requests).toBeGreaterThan(0);
  expect(inProgress.cli_logins).toBeGreaterThan(0);
  const verifier = "pkce-verifier-of-a-login-in-progress";
  await source.db.execute(
    sql`update sso_auth_requests set oidc_code_verifier = ${verifier} where vendor_id = ${owner.vendorId}`,
  );
  const [login] = await source.db.execute<{ code: string }>(
    sql`select user_code as code from cli_logins where vendor_id = ${owner.vendorId} limit 1`,
  );
  expect(login?.code).toMatch(/\w{4}/);
  const keys = await keyPair();
  const { bytes } = await exportOf(source, owner, keys.recipient);
  const archive = await opened(bytes, keys.identity);
  try {
    expect(Object.keys(archive.manifest.tables)).not.toContain("sso_auth_requests");
    expect(Object.keys(archive.manifest.tables)).not.toContain("cli_logins");
    for (const table of Object.keys(archive.manifest.tables)) {
      const text = JSON.stringify(await rowsOf(archive, table));
      expect([text.includes(verifier), text.includes(login?.code ?? "")]).toEqual([false, false]);
    }
  } finally {
    await rm(archive.work, { recursive: true, force: true });
  }
});

async function countsOf(harness: Harness, vendorId: string, tables: readonly string[]) {
  const counts: Record<string, number> = {};
  for (const table of tables) {
    const [row] = await harness.db.execute<{ total: number }>(
      sql`select count(*)::int as total from ${sql.identifier(table)} where vendor_id = ${vendorId}`,
    );
    counts[table] = row?.total ?? 0;
  }
  return counts;
}

test("the import keeps the ids, drops the hosts and the src of cloud, and a second import of the same file conflicts", async () => {
  const owner = await seededVendor(source);
  const keys = await keyPair();
  const { bytes } = await exportOf(source, owner, keys.recipient);
  const destination = target.principal();
  await target.preparePrincipal(destination);
  await withStripeConnections(target, destination);
  const uploaded = await uploadExport(target, destination, bytes, { identity: keys.identity });
  expect(uploaded.status).toBe(201);
  expect(uploaded.json).toMatchObject({ status: "ready", source: "marquekey" });
  const id = String(uploaded.json.id);
  const wrong = await target.request(destination, "POST", `/v1/cloud/imports/${id}/apply`, {
    identity: (await keyPair()).identity,
  });
  expect([wrong.status, (wrong.json as { code: string }).code]).toEqual([422, "import_invalid"]);
  const applied = await target.request(destination, "POST", `/v1/cloud/imports/${id}/apply`, {
    identity: keys.identity,
  });
  expect(applied.status).toBe(200);
  expect(applied.json).toMatchObject({ status: "applied" });

  const plans = importPlans(await portableTables())
    .map((plan) => plan.table.name)
    .filter((name) => name !== "events");
  const before = await countsOf(source, owner.vendorId, plans);
  const after = await countsOf(target, destination.vendorId, plans);
  expect(after).toEqual(before);
  const sourceLicenses = await source.db
    .select({ id: licenses.id })
    .from(licenses)
    .where(eq(licenses.vendorId, owner.vendorId));
  const targetLicenses = await target.db
    .select({ id: licenses.id })
    .from(licenses)
    .where(eq(licenses.vendorId, destination.vendorId));
  expect(targetLicenses.map((row) => row.id).sort()).toEqual(sourceLicenses.map((row) => row.id).sort());
  const [hosts] = await target.db.execute<{ total: number }>(
    sql`select count(*)::int as total from product_hosts where vendor_id = ${destination.vendorId}`,
  );
  expect(hosts?.total).toBe(0);
  const [sources] = await target.db.execute<{ total: number }>(
    sql`select count(*)::int as total from products where vendor_id = ${destination.vendorId} and src_url is not null`,
  );
  expect(sources?.total).toBe(0);

  const again = target.principal();
  await target.preparePrincipal(again);
  const conflict = await uploadExport(target, again, bytes, { identity: keys.identity });
  expect([conflict.status, conflict.json.code]).toEqual([409, "import_id_conflict"]);
});

test("in cloud the import sets the src of every product to the host of the vendor", async () => {
  const owner = await seededVendor(source);
  const keys = await keyPair();
  const { bytes } = await exportOf(source, owner, keys.recipient);
  const destination = target.principal();
  await target.preparePrincipal(destination);
  await withStripeConnections(target, destination);
  await target.db
    .insert(instanceSettings)
    .values({ key: "cloud.vendorHostDomain", value: "vendors.test", updatedAt: target.clock.now() })
    .onConflictDoUpdate({ target: instanceSettings.key, set: { value: "vendors.test" } });
  try {
    const uploaded = await uploadExport(target, destination, bytes, { identity: keys.identity });
    const applied = await target.request(destination, "POST", `/v1/cloud/imports/${String(uploaded.json.id)}/apply`, {
      identity: keys.identity,
    });
    expect(applied.status).toBe(200);
    const [vendor] = await target.db.select().from(vendors).where(eq(vendors.id, destination.vendorId));
    const rows = await target.db.execute<{ src_url: string | null }>(
      sql`select src_url from products where vendor_id = ${destination.vendorId}`,
    );
    expect(rows.length).toBeGreaterThan(0);
    expect(new Set(rows.map((row) => row.src_url))).toEqual(new Set([`https://${vendor?.slug}.vendors.test`]));
  } finally {
    await target.db.delete(instanceSettings).where(eq(instanceSettings.key, "cloud.vendorHostDomain"));
  }
});

test("the import refuses a vendor with live licenses and a key that does not open the file", async () => {
  const owner = await seededVendor(source);
  const keys = await keyPair();
  const { bytes } = await exportOf(source, owner, keys.recipient);
  const wrongKey = await uploadExport(target, target.principal(), bytes, { identity: (await keyPair()).identity });
  expect([wrongKey.status, wrongKey.json.code]).toEqual([422, "import_invalid"]);
  expect(wrongKey.json.report).toMatchObject({ blockers: [expect.objectContaining({ code: "unreadable" })] });
  const busy = target.principal();
  await seededVendor(target).then(async (seeded) => {
    await target.db.update(licenses).set({ vendorId: seeded.vendorId }).where(eq(licenses.vendorId, seeded.vendorId));
    Object.assign(busy, seeded);
  });
  const refused = await uploadExport(target, busy, bytes, { identity: keys.identity });
  expect(refused.status).toBeGreaterThanOrEqual(409);
  const blockers = (refused.json.report as { blockers: { code: string }[] }).blockers.map((blocker) => blocker.code);
  expect(blockers).toContain("has_live_licenses");
});

test("an export to a recipient is hybrid age: only the hybrid identity opens it, and X25519 keys are refused", async () => {
  const owner = await seededVendor(source);
  const keys = await keyPair();
  expect(keys.recipient).toMatch(/^age1pq1[02-9ac-hj-np-z]+$/);
  expect(keys.identity).toMatch(/^AGE-SECRET-KEY-PQ-1[02-9AC-HJ-NP-Z]{58}$/);
  const classic = await generateX25519Identity();
  const refused = await source.request(owner, "POST", "/v1/cloud/exports", {
    scope: "both",
    recipient: await identityToRecipient(classic),
  });
  expect([refused.status, refused.json]).toMatchObject([
    422,
    { code: "wrong_recovery_key", nextStep: "Use the post-quantum key (AGE-SECRET-KEY-PQ-1...)" },
  ]);
  const { bytes } = await exportOf(source, owner, keys.recipient);
  const archive = await opened(bytes, keys.identity);
  try {
    await writeFile(join(archive.work, "classic.age"), bytes);
    await expect(
      openArchive(join(archive.work, "classic.age"), { identity: classic }, archive.work, { maxBytes: 1024 ** 3 }),
    ).rejects.toThrow();
  } finally {
    await rm(archive.work, { recursive: true, force: true });
  }
  const upload = await uploadExport(target, target.principal(), bytes, { identity: classic });
  expect([upload.status, (upload.json as { code: string }).code]).toEqual([422, "wrong_recovery_key"]);
});

test("a suspended vendor lets its owner export and download, and nobody else", async () => {
  const owner = await seededVendor(source);
  await source.db
    .insert(instanceSettings)
    .values({ key: "instance.profile", value: "cloud", updatedAt: source.clock.now() })
    .onConflictDoUpdate({ target: instanceSettings.key, set: { value: "cloud" } });
  try {
    await source.db.update(vendors).set({ status: "suspended" }).where(eq(vendors.id, owner.vendorId));
    await source.db
      .insert(vendorSuspensions)
      .values({ vendorId: owner.vendorId, reason: "abuse", note: null })
      .onConflictDoNothing();
    const keys = await keyPair();
    const created = await source.request(owner, "POST", "/v1/cloud/exports", {
      scope: "test",
      recipient: keys.recipient,
    });
    expect(created.status).toBe(201);
    const admin = { ...owner, role: "admin" as const, userId: undefined };
    const refused = await source.request(admin, "GET", "/v1/cloud/exports");
    expect(refused.status).toBe(403);
    const busy = await source.request(owner, "POST", "/v1/cloud/exports", { scope: "test", recipient: keys.recipient });
    expect([busy.status, (busy.json as { code: string }).code]).toEqual([409, "export_in_progress"]);
    await runExportTick(source.deps);
    const [row] = await source.db.select().from(dataExports).where(eq(dataExports.vendorId, owner.vendorId));
    expect(row?.status).toBe("ready");
    expect(row?.keyEnc).toBeNull();
  } finally {
    await source.db.delete(instanceSettings).where(eq(instanceSettings.key, "instance.profile"));
  }
});
