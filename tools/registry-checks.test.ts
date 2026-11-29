import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { REGISTRY_KINDS, renderRegistry } from "./generate-registries.ts";
import {
  findInvalidKeys,
  findMissingFields,
  findPrefixProblems,
  findUnregisteredUses,
  REGISTRY_RULES,
  runRegistryChecks,
} from "./registry-checks.ts";

const rule = (name: string) => {
  const found = REGISTRY_RULES.find((candidate) => candidate.name === name);
  assert.ok(found);
  return found;
};

test("check-errors: a code outside the registry, a badly named code and an entry without docPath or nextStep fail", () => {
  const errors = rule("check-errors");
  assert.deepEqual(findInvalidKeys({ license_expired: {}, LicenseExpired: {}, "a.b": {} }, errors.keyPattern), [
    "LicenseExpired",
    "a.b",
  ]);
  assert.deepEqual(
    findMissingFields(
      {
        ok: { status: 400, owner: "01", message: "m", nextStep: "n", docPath: "errors/ok" },
        bad: { status: 400, owner: "01", message: "m", docPath: "errors/bad" },
      },
      errors.requiredFields,
    ),
    ["bad.nextStep"],
  );
  const sources = { "apps/api/src/x.ts": 'throw new AppError("ghost", d); throw new AppError("known", d);' };
  assert.deepEqual(findUnregisteredUses(sources, errors.usages, new Set(["known"])), ['apps/api/src/x.ts: "ghost"']);
});

test("check-settings: a setting read in code but missing from the catalog, or without schema, default and range, fails", () => {
  const settings = rule("check-settings");
  assert.deepEqual(findInvalidKeys({ "activations.refresh.interval": {}, Bad: {}, flat: {} }, settings.keyPattern), [
    "Bad",
    "flat",
  ]);
  assert.deepEqual(
    findMissingFields({ "a.b": { scope: "vendor", schema: 1, default: 0, owner: "01" } }, settings.requiredFields),
    ["a.b.planControlled"],
  );
  assert.deepEqual(
    findMissingFields(
      { "a.b": { scope: "vendor", schema: 1, default: 0, planControlled: false, owner: "01" } },
      settings.requiredFields,
    ),
    [],
  );
  const sources = {
    "apps/api/src/x.ts":
      'await instanceSetting(deps.db, "a.unknown"); await instanceSetting(db, "a.b"); await vendorSetting(db, vendorId, "a.ghost")',
  };
  assert.deepEqual(findUnregisteredUses(sources, settings.usages, new Set(["a.b"])), [
    'apps/api/src/x.ts: "a.unknown"',
    'apps/api/src/x.ts: "a.ghost"',
  ]);
});

test("check-events: a recordEvent action outside the catalog or with a bad name fails", () => {
  const events = rule("check-events");
  assert.deepEqual(
    findInvalidKeys(
      { "license.created": {}, "license.keyRotated": {}, license_created: {}, "a.b.c": {} },
      events.keyPattern,
    ),
    ["license.keyRotated", "license_created", "a.b.c"],
  );
  assert.deepEqual(
    findInvalidKeys(
      { "api_key.created": {}, "test_data.deleted": {}, "activation_link.created": {} },
      events.keyPattern,
    ),
    [],
  );
  const sources = {
    "apps/api/src/x.ts":
      'recordEvent(tx, "license.ghost"); recordEvent(tx, { action: "license.other" }); recordEvent(tx, "license.created")',
  };
  assert.deepEqual(findUnregisteredUses(sources, events.usages, new Set(["license.created"])), [
    'apps/api/src/x.ts: "license.ghost"',
    'apps/api/src/x.ts: "license.other"',
  ]);
});

test("check-jobs: a job name outside the registry or with a bad name fails", () => {
  const jobs = rule("check-jobs");
  assert.deepEqual(findInvalidKeys({ "licenses.expiring.notify": {}, notify: {} }, jobs.keyPattern), ["notify"]);
});

test("check-jobs: pg-boss work, send and schedule calls with a name outside the registry fail", () => {
  const jobs = rule("check-jobs");
  const sources = {
    "apps/api/src/x.ts":
      'boss.work("a.b.c", fn); boss.send("a.b.ghost", {}); await boss.schedule("a.b.late", "* * * * *")',
  };
  assert.deepEqual(findUnregisteredUses(sources, jobs.usages, new Set(["a.b.c"])), [
    'apps/api/src/x.ts: "a.b.ghost"',
    'apps/api/src/x.ts: "a.b.late"',
  ]);
});

test("check-prefixes: a duplicated or malformed prefix and a newId prefix outside the registry fail", () => {
  assert.deepEqual(findPrefixProblems({ license: "lic_", activation: { prefix: "act_" } }), []);
  assert.equal(findPrefixProblems({ a: "lic_", b: "lic_" }).length, 1);
  assert.equal(findPrefixProblems({ a: "Lic_" }).length, 1);
  assert.equal(findPrefixProblems({ a: "lic" }).length, 1);
  assert.equal(findPrefixProblems({ a: "licens_" }).length, 1);
  const sources = { "apps/api/src/x.ts": 'newId("ghost_", now); newId("lic_", now)' };
  const results = runRegistryChecks({ "id-prefixes": { license: "lic_" } }, sources);
  assert.equal(results.find((result) => result.check === "check-prefixes")?.problems.length, 1);
});

test("the script passes on empty registries and fails on bad keys, unregistered uses, missing or misnamed registries and no files", async () => {
  const dir = await mkdtemp(join(tmpdir(), "check-registries-"));
  try {
    const write = async (file: string, content: string) => {
      await mkdir(dirname(join(dir, file)), { recursive: true });
      await writeFile(join(dir, file), content);
    };
    const kindOf = (name: string) => {
      const kind = REGISTRY_KINDS.find((candidate) => candidate.file === name);
      assert.ok(kind);
      return kind;
    };
    const registry = (name: string, body?: string) =>
      write(
        `packages/platform/src/${name}.ts`,
        body === undefined ? renderRegistry(kindOf(name), []) : `export const ${kindOf(name).exportName} = ${body};\n`,
      );
    const run = () =>
      spawnSync(process.execPath, [join(import.meta.dirname, "check-registries.ts"), "--root", dir]).status;
    assert.equal(run(), 1);
    for (const kind of REGISTRY_KINDS) {
      await registry(kind.file);
    }
    await write("apps/api/src/a/a.service.ts", "export const x = 1;\n");
    assert.equal(run(), 0);
    await write("apps/api/src/a/a.service.ts", 'recordEvent(tx, "license.ghost");\n');
    assert.equal(run(), 1);
    await write("apps/api/src/a/a.service.ts", "export const x = 1;\n");
    await registry("events", "{ BadKey: {} }");
    assert.equal(run(), 1);
    await registry("events");
    await write("packages/platform/src/jobs.ts", "export const WRONG = {};\n");
    assert.equal(run(), 1);
    await registry("jobs");
    await write("packages/platform/src/id-prefixes.ts", "export const ID_PREFIXES = {\n");
    assert.equal(run(), 1);
    await registry("id-prefixes");
    await rm(join(dir, "packages/platform/src/errors.ts"));
    assert.equal(run(), 1);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
