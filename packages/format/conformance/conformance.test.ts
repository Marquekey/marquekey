import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { diffOutcome } from "./compare.ts";
import { loadVectors, runConformance, scriptCommand, type VerifierCommand } from "./runner.ts";

const vectorsDir = fileURLToPath(new URL("../vectors/v1", import.meta.url));
const devRootFlags = ["--conditions=marquekey-dev-root"];

function localCommand(relative: string, extra: string[] = []): VerifierCommand {
  return scriptCommand(fileURLToPath(new URL(relative, import.meta.url)), extra);
}

const adapter = localCommand("../bin/format-verify-cli.ts");
const devRootAdapter = localCommand("../bin/format-verify-cli.ts", devRootFlags);

function cli(args: string[]) {
  const { command, args: script } = localCommand("./cli.ts");
  const run = spawnSync(command, [...script, ...args], {
    encoding: "utf8",
  });
  return { status: run.status, stdout: run.stdout };
}

test("the TS adapter passes every vector with the dev-root build in its own process", async () => {
  const vectors = await loadVectors(vectorsDir);
  const report = await runConformance({
    vectors,
    verifier: adapter,
    devRootVerifier: devRootAdapter,
    timeoutMs: 10000,
  });
  expect(vectors.some((vector) => vector.build === "dev-root")).toBe(true);
  expect(report.results.filter((result) => result.status !== "passed")).toEqual([]);
  expect(report.passed).toBe(vectors.length);
}, 60000);

test("dev-root vectors are skipped without a dev-root command", async () => {
  const vectors = (await loadVectors(vectorsDir)).filter((vector) => vector.id === "valid/dev-root");
  const report = await runConformance({ vectors, verifier: adapter });
  expect(report.skipped).toBe(1);
  expect(report.passed).toBe(0);
});

test("the plain adapter does not accept the dev root", async () => {
  const vectors = (await loadVectors(vectorsDir)).filter((vector) => vector.id === "valid/dev-root");
  const report = await runConformance({ vectors, verifier: adapter, devRootVerifier: adapter });
  expect(report.failed).toBe(1);
});

test("a verifier that ignores aud fails the wrong_audience vectors a product swap can bypass", async () => {
  const vectors = await loadVectors(vectorsDir);
  const report = await runConformance({
    vectors,
    verifier: localCommand("./fixtures/broken-audience.ts"),
    devRootVerifier: localCommand("./fixtures/broken-audience.ts", devRootFlags),
    timeoutMs: 10000,
  });
  const expected = vectors
    .filter((vector) => (vector.expected as { code?: string }).code === "wrong_audience")
    .map((vector) => vector.id)
    .sort();
  expect(expected.length).toBe(4);
  expected.splice(expected.indexOf("errors/leaf-audience-other"), 1);
  expect(
    report.results
      .filter((result) => result.status === "failed")
      .map((result) => result.id)
      .sort(),
  ).toEqual(expected);
  expect(report.timedOut).toBe(0);
}, 60000);

test("a hanging verifier times out per vector and the run continues", async () => {
  const vectors = (await loadVectors(vectorsDir)).slice(0, 3);
  const report = await runConformance({ vectors, verifier: localCommand("./fixtures/hanging.ts"), timeoutMs: 200 });
  expect(report.results.map((result) => result.status)).toEqual(["timeout", "timeout", "timeout"]);
}, 20000);

test("a reply passes only with exactly the expected keys plus id", () => {
  expect(diffOutcome({ result: "valid" }, { id: "x", result: "valid" })).toEqual([]);
  const extra = diffOutcome({ result: "valid" }, { id: "x", result: "valid", code: "bad_signature" });
  expect(extra.map((diff) => diff.field)).toEqual(["code"]);
  expect(diffOutcome({ result: "valid", warnings: [] }, { id: "x", result: "valid" }).map((d) => d.field)).toEqual([
    "warnings",
  ]);
});

test("a stray output line fails one vector and every later vector still passes", async () => {
  const vectors = (await loadVectors(vectorsDir)).filter((vector) => vector.build !== "dev-root").slice(0, 6);
  const stray = localCommand("./fixtures/stray-line.ts");
  const report = await runConformance({
    vectors,
    verifier: { ...stray, args: [...stray.args, vectors[0]?.id ?? ""] },
    timeoutMs: 10000,
  });
  expect(report.results.map((result) => result.status)).toEqual([
    "failed",
    "passed",
    "passed",
    "passed",
    "passed",
    "passed",
  ]);
}, 30000);

test("the runner sends one line and waits for its reply before the next", async () => {
  const vectors = (await loadVectors(vectorsDir)).filter((vector) => vector.build !== "dev-root").slice(0, 8);
  const report = await runConformance({
    vectors,
    verifier: localCommand("./fixtures/overlap-detector.ts"),
    timeoutMs: 10000,
  });
  expect(report.passed).toBe(8);
}, 30000);

test("the report text and exit codes follow spec 5.13", () => {
  const ok = cli(["--filter", "errors/crit", ...[adapter.command, ...adapter.args]]);
  expect(ok.status).toBe(0);
  expect(ok.stdout).toBe("passed 1/1, failed 0, timed out 0, skipped 0\n");
  const skipped = cli(["--filter", "valid/dev-root", adapter.command, ...adapter.args]);
  expect(skipped.status).toBe(1);
  expect(skipped.stdout).toBe("SKIP valid/dev-root\npassed 1/2, failed 0, timed out 0, skipped 1\n");
  const hung = cli([
    "--filter",
    "errors/crit",
    "--timeout",
    "200",
    ...[localCommand("./fixtures/hanging.ts").command, ...localCommand("./fixtures/hanging.ts").args],
  ]);
  expect(hung.status).toBe(1);
  expect(hung.stdout).toBe("TIMEOUT errors/crit\npassed 0/1, failed 0, timed out 1, skipped 0\n");
  expect(cli([]).status).toBe(2);
});

test("the adapter answers every off-spec probe like the Go adapter, one line per probe, never splitting a reply", async () => {
  const probes = JSON.parse(
    await readFile(fileURLToPath(new URL("./fixtures/adapter-probes.json", import.meta.url)), "utf8"),
  ) as { name: string; line: string; reply: unknown }[];
  const run = spawnSync(adapter.command, adapter.args, {
    input: probes.map((probe) => `${probe.line}\n`).join(""),
    encoding: "utf8",
  });
  expect(/[\u2028\u2029]/.test(run.stdout)).toBe(false);
  const replies = run.stdout.split("\n").filter((line) => line !== "");
  expect(replies.length).toBe(probes.length);
  probes.forEach((probe, index) => {
    expect({ name: probe.name, reply: JSON.parse(replies[index] ?? "") }).toEqual({
      name: probe.name,
      reply: probe.reply,
    });
  });
}, 30000);
