import { fileURLToPath } from "node:url";
import { DEFAULT_TIMEOUT_MS, formatReport, loadVectors, runConformance, type VerifierCommand } from "./runner.ts";

const USAGE =
  "usage: conformance [--vectors <dir>] [--timeout <ms>] [--filter <prefix>] <executable> [args...] [--dev-root-command <executable> [args...]]";

function fail(message: string): never {
  process.stderr.write(`${message}\n${USAGE}\n`);
  process.exit(2);
}

function toCommand(tokens: string[]): VerifierCommand | undefined {
  const [command, ...args] = tokens;
  return command === undefined ? undefined : { command, args };
}

async function main(argv: string[]): Promise<void> {
  let vectorsDir = fileURLToPath(new URL("../vectors/v1", import.meta.url));
  let timeoutMs = DEFAULT_TIMEOUT_MS;
  let filter = "";
  let index = 0;
  while (argv[index]?.startsWith("--") && argv[index] !== "--dev-root-command") {
    const flag = argv[index];
    const value = argv[index + 1];
    if (value === undefined) {
      fail(`missing value for ${flag}`);
    }
    if (flag === "--vectors") {
      vectorsDir = value;
    } else if (flag === "--timeout") {
      timeoutMs = Number(value);
      if (!Number.isInteger(timeoutMs) || timeoutMs <= 0) {
        fail("--timeout must be a positive integer");
      }
    } else if (flag === "--filter") {
      filter = value;
    } else {
      fail(`unknown flag ${flag}`);
    }
    index += 2;
  }
  const rest = argv.slice(index);
  const split = rest.indexOf("--dev-root-command");
  const verifier = toCommand(split === -1 ? rest : rest.slice(0, split));
  if (verifier === undefined) {
    fail("missing verifier command");
  }
  const devRootVerifier = split === -1 ? undefined : toCommand(rest.slice(split + 1));
  if (split !== -1 && devRootVerifier === undefined) {
    fail("missing command after --dev-root-command");
  }
  const vectors = (await loadVectors(vectorsDir)).filter((vector) => vector.id.startsWith(filter));
  const report = await runConformance({
    vectors,
    verifier,
    ...(devRootVerifier === undefined ? {} : { devRootVerifier }),
    timeoutMs,
  });
  process.stdout.write(`${formatReport(report)}\n`);
  process.exit(report.passed === report.total && report.total > 0 ? 0 : 1);
}

await main(process.argv.slice(2));
