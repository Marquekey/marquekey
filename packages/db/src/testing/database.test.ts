import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const DB_PACKAGE = join(import.meta.dirname, "..", "..");

const WIDGETS_SCHEMA = `import { pgTable, text } from "drizzle-orm/pg-core";
import { tenantFk, tenantKey, vendorRef } from "../columns.ts";
import { vendors } from "../vendors/vendors.schema.ts";
export const widgets = pgTable("widgets", { id: text("id").primaryKey(), vendorId: vendorRef() }, (t) => [
  tenantKey(t, t.vendorId),
  tenantFk([t.vendorId], [vendors.id]),
]);
`;

const PROBE = `import { createTestDatabase, migrateForTests } from "./src/testing/database.ts";
import { findSchemaViolations } from "./src/testing/schema-rules.ts";
const database = await createTestDatabase("probe");
try {
  await migrateForTests(database.url);
  const [row] = await database.sql\`select to_regclass('widgets')::text as name\`;
  const violations = await findSchemaViolations(database.sql);
  console.log(JSON.stringify({ table: row?.name ?? null, violations }));
} finally {
  await database.drop();
}
`;

test("a feature table without a generated migration reaches the test database and the schema rules", () => {
  const copy = mkdtempSync(join(tmpdir(), "marquekey-branch-schema-"));
  try {
    for (const entry of ["drizzle.config.ts", "package.json", "src", "migrations"]) {
      cpSync(join(DB_PACKAGE, entry), join(copy, entry), { recursive: true });
    }
    symlinkSync(join(DB_PACKAGE, "node_modules"), join(copy, "node_modules"));
    mkdirSync(join(copy, "src", "widgets"));
    writeFileSync(join(copy, "src", "widgets", "widgets.schema.ts"), WIDGETS_SCHEMA);
    writeFileSync(join(copy, "probe.ts"), PROBE);
    const result = spawnSync(process.execPath, ["probe.ts"], { cwd: copy, encoding: "utf8" });
    assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
    const lastLine = result.stdout.trim().split("\n").at(-1) ?? "";
    assert.deepEqual(JSON.parse(lastLine), { table: "widgets", violations: [] });
  } finally {
    rmSync(copy, { recursive: true, force: true });
  }
});
