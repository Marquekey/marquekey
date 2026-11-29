import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { readSourcePages } from "./build-content.ts";
import { extractSnippets, groupSnippets, type PageSnippets } from "./snippets.ts";

const DOCS_DIR = fileURLToPath(new URL("..", import.meta.url));
const REPO_ROOT = fileURLToPath(new URL("../../..", import.meta.url));
const SCRATCH_ROOT = join(DOCS_DIR, ".snippets");
const PRODUCT = "prod_dev";
const DEV_PORT = 4242;
const RUN_TIMEOUT_MS = 120_000;
const READY_TIMEOUT_MS = 60_000;
const STOP_TIMEOUT_MS = 5_000;
const DEV_ROOT_CONDITION = "marquekey-dev-root";

export interface SnippetServer {
  url: string;
  product: string;
  licenseKey: string;
  devPublicKey: string;
}

export interface PageResult {
  slug: string;
  language: string;
  ok: boolean;
  output: string;
}

function assertPortFree(port: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once("error", () => reject(new Error(`run-snippets: port ${port} is busy; the docs show 127.0.0.1:${port}`)));
    probe.listen(port, "127.0.0.1", () => probe.close(() => resolve()));
  });
}

export function buildCli(directory: string): string {
  const binary = join(directory, "marquekey");
  const built = spawnSync("go", ["build", "-o", binary, "./cmd/marquekey"], {
    cwd: join(REPO_ROOT, "apps/cli"),
    encoding: "utf8",
  });
  if (built.status !== 0) {
    throw new Error(`go build failed: ${built.stderr}`);
  }
  return binary;
}

export interface DevServer extends SnippetServer {
  stop(): Promise<void>;
}

export async function startDevServer(
  binary: string,
  directory: string,
  options: { readyTimeoutMs?: number; stopTimeoutMs?: number; args?: string[] } = {},
): Promise<DevServer> {
  const readyTimeoutMs = options.readyTimeoutMs ?? READY_TIMEOUT_MS;
  const stopTimeoutMs = options.stopTimeoutMs ?? STOP_TIMEOUT_MS;
  const config = mkdtempSync(join(directory, "config-"));
  const child: ChildProcess = spawn(
    binary,
    options.args ?? ["dev", "--json", "--port", String(DEV_PORT), "--features", "sso,audit", "--limit", "seats=10"],
    { env: { ...process.env, XDG_CONFIG_HOME: config, NO_COLOR: "1" }, stdio: ["ignore", "pipe", "pipe"] },
  );
  let errors = "";
  child.stderr?.on("data", (chunk: Buffer) => {
    errors += chunk.toString();
  });
  const stop = () =>
    new Promise<void>((resolve) => {
      if (child.exitCode !== null || child.signalCode !== null) {
        resolve();
        return;
      }
      const timer = setTimeout(() => child.kill("SIGKILL"), stopTimeoutMs);
      child.once("exit", () => {
        clearTimeout(timer);
        resolve();
      });
      child.kill("SIGINT");
    });
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`marquekey dev was not ready after ${readyTimeoutMs} ms: ${errors}`));
    }, readyTimeoutMs);
    child.once("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`marquekey dev exited with ${code}: ${errors}`));
    });
    createInterface({ input: child.stdout as NodeJS.ReadableStream }).on("line", (line) => {
      let event: (SnippetServer & { type: string }) | null = null;
      try {
        event = JSON.parse(line) as SnippetServer & { type: string };
      } catch {
        return;
      }
      if (event?.type === "ready") {
        clearTimeout(timer);
        resolve({ ...event, stop });
      }
    });
  });
}

function writeScaffold(directory: string, page: PageSnippets, server: SnippetServer) {
  if (page.language === "go") {
    const sdk = join(REPO_ROOT, "packages/sdk-go");
    writeFileSync(
      join(directory, "go.mod"),
      [
        "module snippets",
        "",
        "go 1.25",
        "",
        "require (",
        "\tmarquekey.com/go v0.0.0",
        "\tmarquekey.com/go/format v0.0.0",
        ")",
        "",
        `replace marquekey.com/go => ${sdk}`,
        `replace marquekey.com/go/format => ${join(sdk, "format")}`,
        "",
      ].join("\n"),
    );
    writeFileSync(
      join(directory, "license_dev.go"),
      `//go:build marquekeydev\n\npackage main\n\nconst devPublicKey = ${JSON.stringify(server.devPublicKey)}\n`,
    );
    return;
  }
  writeFileSync(
    join(directory, "package.json"),
    JSON.stringify({
      name: "snippets",
      type: "module",
      imports: { "#marquekey-dev": { [DEV_ROOT_CONDITION]: "./license.dev.ts", default: "./license.nodev.ts" } },
    }),
  );
  writeFileSync(
    join(directory, "tsconfig.json"),
    JSON.stringify({ compilerOptions: { baseUrl: ".", paths: { "@/*": ["./src/*"] } } }),
  );
  writeFileSync(
    join(directory, "license.dev.ts"),
    `export const devPublicKey: string | undefined = ${JSON.stringify(server.devPublicKey)};\n`,
  );
  writeFileSync(join(directory, "license.nodev.ts"), "export const devPublicKey: string | undefined = undefined;\n");
}

function command(page: PageSnippets): [string, string[]] {
  if (page.language === "go") {
    return ["go", ["test", "-count=1", "-tags", "marquekeydev", "./..."]];
  }
  return ["bun", [`--conditions=${DEV_ROOT_CONDITION}`, page.entry]];
}

function execute(
  directory: string,
  page: PageSnippets,
  server: SnippetServer,
  config: string,
  withKey: boolean,
): Promise<PageResult> {
  const [program, args] = command(page);
  const environment = { ...process.env };
  delete environment.LICENSE_KEY;
  const child = spawn(program, args, {
    cwd: directory,
    env: {
      ...environment,
      XDG_CONFIG_HOME: config,
      GOWORK: "off",
      GOFLAGS: "-mod=mod",
      NO_COLOR: "1",
      ...(withKey ? { LICENSE_KEY: server.licenseKey } : {}),
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  const collect = (chunk: Buffer) => {
    output += chunk.toString();
  };
  child.stdout?.on("data", collect);
  child.stderr?.on("data", collect);
  const timer = setTimeout(() => child.kill("SIGKILL"), RUN_TIMEOUT_MS);
  return new Promise((resolve) => {
    child.once("exit", (code) => {
      clearTimeout(timer);
      resolve({ slug: page.slug, language: page.language, ok: code === 0, output });
    });
  });
}

export async function runPage(page: PageSnippets, server: SnippetServer, root: string): Promise<PageResult> {
  const directory = mkdtempSync(join(root, "page-"));
  writeScaffold(directory, page, server);
  for (const [name, code] of page.files) {
    const target = join(directory, name);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, page.language === "go" || name !== page.entry ? code : `${code}\nprocess.exit(0);\n`);
  }
  const config = mkdtempSync(join(directory, "config-"));
  const first = await execute(directory, page, server, config, true);
  if (!first.ok) {
    return first;
  }
  const second = await execute(directory, page, server, config, false);
  return { ...second, output: `second run without LICENSE_KEY\n${second.output}` };
}

export async function collectPages(only?: string): Promise<PageSnippets[]> {
  const sources = await readSourcePages(join(DOCS_DIR, "content"));
  const snippets = sources
    .filter(({ slug }) => only === undefined || slug === only)
    .flatMap(({ slug, source }) => extractSnippets(slug, source));
  return groupSnippets(snippets);
}

export async function runSnippets(options: { page?: string; server?: SnippetServer }): Promise<PageResult[]> {
  const pages = await collectPages(options.page);
  mkdirSync(SCRATCH_ROOT, { recursive: true });
  const root = mkdtempSync(join(SCRATCH_ROOT, "run-"));
  const scratch = mkdtempSync(join(tmpdir(), "marquekey-snippets-"));
  let dev: DevServer | null = null;
  try {
    let server = options.server;
    if (server === undefined) {
      await assertPortFree(DEV_PORT);
      dev = await startDevServer(buildCli(scratch), scratch);
      server = dev;
    }
    const results: PageResult[] = [];
    for (const page of pages) {
      results.push(await runPage(page, server, root));
    }
    return results;
  } finally {
    await dev?.stop();
    rmSync(root, { recursive: true, force: true });
    rmSync(scratch, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const { values } = parseArgs({
    options: {
      page: { type: "string" },
      target: { type: "string", default: "dev" },
      url: { type: "string" },
      "license-key": { type: "string" },
      "dev-public-key": { type: "string" },
    },
  });
  let server: SnippetServer | undefined;
  if (values.target === "external") {
    const url = values.url ?? process.env.MARQUEKEY_SNIPPETS_URL;
    const licenseKey = values["license-key"] ?? process.env.MARQUEKEY_SNIPPETS_LICENSE_KEY;
    const devPublicKey = values["dev-public-key"] ?? process.env.MARQUEKEY_SNIPPETS_DEV_PUBLIC_KEY;
    if (url === undefined || licenseKey === undefined || devPublicKey === undefined) {
      console.error("run-snippets: --target external needs --url, --license-key and --dev-public-key");
      process.exit(2);
    }
    if (url !== `http://127.0.0.1:${DEV_PORT}`) {
      console.error(`run-snippets: the blocks are written for http://127.0.0.1:${DEV_PORT}, so --url must be that`);
      process.exit(2);
    }
    server = { url, licenseKey, devPublicKey, product: PRODUCT };
  } else if (values.target !== "dev") {
    console.error("run-snippets: --target is dev or external");
    process.exit(2);
  }
  const results = await runSnippets({
    ...(values.page === undefined ? {} : { page: values.page }),
    ...(server ? { server } : {}),
  });
  for (const result of results) {
    console.log(`${result.ok ? "ok  " : "FAIL"} ${result.slug} (${result.language})`);
    if (!result.ok) {
      console.error(result.output);
    }
  }
  if (results.length === 0) {
    console.error("run-snippets: no test blocks found");
    process.exit(1);
  }
  process.exit(results.every((result) => result.ok) ? 0 : 1);
}
