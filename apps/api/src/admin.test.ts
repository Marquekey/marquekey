import { expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { events } from "@marquekey/db/events";
import { fixtureId, seededRandom } from "@marquekey/db/testing/fixtures";
import { twoFactors } from "@marquekey/db/two-factors";
import { users } from "@marquekey/db/users";
import { vendorKek } from "@marquekey/db/vendors";
import { and, eq } from "drizzle-orm";
import { findCommand, runCommand as run } from "./admin.ts";
import { type AdminIo, discoverAdminCommands } from "./infra/admin.registry.ts";
import { loadConfig } from "./infra/config.ts";
import { createDeps } from "./infra/deps.ts";
import { silentLog } from "./infra/logger.ts";
import { useHarness } from "./infra/testing.ts";

const harness = useHarness("admin");
const commands = await discoverAdminCommands();
const runCommand = (deps: Parameters<typeof run>[0], args: string[], io: AdminIo) => run(deps, args, io, commands);
const random = seededRandom("admin");
const envOf = ({ environment: _, MARQUEKEY_INTERNAL_PORT: _port, ...config }: typeof harness.config) => config;

function io(stdin = "") {
  const out: string[] = [];
  const err: string[] = [];
  const handle: AdminIo = { out: (line) => out.push(line), err: (line) => err.push(line), stdin: async () => stdin };
  return { out, err, handle };
}

test("an unknown command prints the usage and exits with 2", async () => {
  const run = io();
  expect(findCommand(commands, ["kek", "spin"])).toBeNull();
  expect(await runCommand(harness.deps, ["kek", "spin"], run.handle)).toBe(2);
  expect(run.err.join("\n")).toContain("marquekey-admin kek rotate --finish");
});

test("setup-link prints a single-use link while the instance has no operator", async () => {
  const run = io();
  expect(await runCommand(harness.deps, ["setup-link"], run.handle)).toBe(0);
  expect(run.out[0]).toContain("/setup?token=mk_setup_");
});

test("user reset-2fa removes the second factors and signs the user out", async () => {
  const vendorId = fixtureId(random, "ven_");
  const user = await harness.createUser({ vendorId, role: "owner", withTotp: true });
  const run = io();
  expect(await runCommand(harness.deps, ["user", "reset-2fa", user.email.toUpperCase()], run.handle)).toBe(0);
  expect(run.out[0]).toContain("authenticator app removed");
  expect(await harness.db.select().from(twoFactors).where(eq(twoFactors.userId, user.userId))).toEqual([]);
  const [row] = await harness.db.select().from(users).where(eq(users.id, user.userId));
  expect(row?.twoFactorEnabled).toBe(false);
  const recorded = await harness.db
    .select()
    .from(events)
    .where(and(eq(events.vendorId, vendorId), eq(events.action, "user.second_factor_reset")));
  expect(recorded).toHaveLength(1);
  expect(await runCommand(harness.deps, ["user", "reset-2fa", "nobody@example.com"], io().handle)).toBe(1);
});

test("operator set moves the operator to an owner and refuses someone who is not an owner", async () => {
  const vendorId = fixtureId(random, "ven_");
  const current = await harness.createUser({ vendorId, role: "owner", isOperator: true });
  const next = await harness.createUser({ vendorId, role: "owner" });
  const viewer = await harness.createUser({ vendorId, role: "viewer" });
  expect(await runCommand(harness.deps, ["operator", "set", viewer.email], io().handle)).toBe(1);
  expect(await runCommand(harness.deps, ["operator", "set", next.email], io().handle)).toBe(0);
  const operators = await harness.db.select({ id: users.id }).from(users).where(eq(users.isInstanceOperator, true));
  expect(operators.map((row) => row.id)).toEqual([next.userId]);
  expect(operators.map((row) => row.id)).not.toContain(current.userId);
});

test("tls-ask-secret set reads the secret from stdin and refuses a short one", async () => {
  expect(await runCommand(harness.deps, ["tls-ask-secret", "set"], io("short").handle)).toBe(1);
  expect(await runCommand(harness.deps, ["tls-ask-secret", "set"], io(`${"x".repeat(40)}\n`).handle)).toBe(0);
});

test("kek rotate needs the previous KEK, re-wraps, and --finish confirms the new KEK alone opens every data key", async () => {
  const vendorId = fixtureId(random, "ven_");
  await harness.createUser({ vendorId, role: "owner" });
  const sealed = await harness.deps.secrets.seal(harness.db, { vendorId }, "kept", "webhooks:wh_x");
  const noPrevious = io();
  expect(await runCommand(harness.deps, ["kek", "rotate"], noPrevious.handle)).toBe(1);
  expect(noPrevious.err[0]).toContain("MARQUEKEY_KEK_PREVIOUS");

  const fresh = randomBytes(32).toString("base64");
  const rotating = loadConfig({
    ...envOf(harness.config),
    PORT: String(harness.config.PORT),
    MARQUEKEY_KEK: fresh,
    MARQUEKEY_KEK_PREVIOUS: harness.config.MARQUEKEY_KEK,
  });
  const rotatingDeps = createDeps(rotating, harness.db, { log: silentLog });
  expect(await runCommand(rotatingDeps, ["kek", "rotate", "--finish"], io().handle)).toBe(1);
  const run = io();
  expect(await runCommand(rotatingDeps, ["kek", "rotate"], run.handle)).toBe(0);
  expect(run.out[0]).toMatch(/^\d+ data keys wrapped/);

  const finished = createDeps(
    loadConfig({ ...envOf(harness.config), PORT: String(harness.config.PORT), MARQUEKEY_KEK: fresh }),
    harness.db,
    {
      log: silentLog,
    },
  );
  const finish = io();
  expect(await runCommand(finished, ["kek", "rotate", "--finish"], finish.handle)).toBe(0);
  expect(await finished.secrets.open(harness.db, { vendorId }, sealed, "webhooks:wh_x")).toBe("kept");
});

test("backup open-secrets runs without configuration or database and refuses a file without a key", async () => {
  const run = io("no key here");
  expect(await runCommand(null, ["backup", "open-secrets", "/nonexistent.tar"], run.handle)).toBe(1);
  expect(run.err.join("\n")).toContain("AGE-SECRET-KEY");
  expect(await runCommand(null, ["backup", "now"], io().handle)).toBe(1);
});

test("kek recover marks a data key lost only when no KEK opens it, after confirmation, and audits it", async () => {
  const vendorId = fixtureId(random, "ven_");
  await harness.createUser({ vendorId, role: "owner" });
  const old = await harness.deps.secrets.seal(harness.db, { vendorId }, "old", "roots:old");
  const args = ["kek", "recover", "--vendor", vendorId];
  const opens = io("yes");
  expect(await runCommand(harness.deps, args, opens.handle)).toBe(1);
  expect(opens.err.join("\n")).toContain("opens");
  const lostDeps = createDeps(
    loadConfig({
      ...envOf(harness.config),
      PORT: String(harness.config.PORT),
      MARQUEKEY_KEK: randomBytes(32).toString("base64"),
    }),
    harness.db,
    { log: silentLog },
  );
  expect(await runCommand(lostDeps, args, io("no").handle)).toBe(1);
  const statuses = async () =>
    (await harness.db.select().from(vendorKek).where(eq(vendorKek.vendorId, vendorId)).orderBy(vendorKek.version)).map(
      (row) => [row.version, row.status],
    );
  expect(await statuses()).toEqual([[1, "active"]]);
  expect(await runCommand(lostDeps, [...args, "--yes"], io().handle)).toBe(0);
  expect(await statuses()).toEqual([
    [1, "lost"],
    [2, "active"],
  ]);
  const recorded = await harness.db
    .select()
    .from(events)
    .where(and(eq(events.vendorId, vendorId), eq(events.action, "data_key.marked_lost")));
  expect(recorded).toHaveLength(1);
  const fresh = await lostDeps.secrets.seal(harness.db, { vendorId }, "new", "roots:new");
  expect(await lostDeps.secrets.open(harness.db, { vendorId }, fresh, "roots:new")).toBe("new");
  await expect(lostDeps.secrets.open(harness.db, { vendorId }, old, "roots:old")).rejects.toThrow();
});
