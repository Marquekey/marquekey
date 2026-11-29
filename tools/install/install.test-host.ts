import { execFile, spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { renderRelease } from "./install.render.ts";

const run = promisify(execFile);
const IMAGE = "ubuntu:24.04";
const FAKES = fileURLToPath(new URL("./testdata/fakes", import.meta.url));
const hosts: string[] = [];

export const INSTALLER_URL = "https://get.example.test/install.sh";
export const UPDATES_URL = "https://get.example.test/releases";
export const REPOSITORY = "example-org/example-repo";
export const digest = (char: string) => `sha256:${char.repeat(64)}`;

export function release(version = "0.1.0", serverDigest = digest("a"), minimumVersion = "0.0.0") {
  return renderRelease({
    version,
    serverImage: `ghcr.io/marquekey/server@${serverDigest}`,
    repository: REPOSITORY,
    installerUrl: INSTALLER_URL,
    updatesUrl: UPDATES_URL,
    minimumVersion,
  });
}

const REMOVE_TIMEOUT_MS = 300_000;

export function removeHosts() {
  const started = hosts.splice(0);
  if (started.length > 0) {
    spawnSync("docker", ["rm", "-f", ...started], { stdio: "ignore", timeout: REMOVE_TIMEOUT_MS });
  }
}

export const REMOVE_HOSTS_TIMEOUT_MS = REMOVE_TIMEOUT_MS;
process.on("exit", removeHosts);

export interface Result {
  code: number;
  stdout: string;
  stderr: string;
}

function execIn(id: string, command: string, input?: string): Promise<Result> {
  return new Promise((resolve) => {
    const child = spawn("docker", ["exec", "-i", id, "sh", "-c", command]);
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("close", (code) => resolve({ code: code ?? 1, stdout, stderr }));
    child.stdin.end(input ?? "");
  });
}

export async function startHost() {
  const { stdout } = await run("docker", ["run", "-d", "--rm", "-v", `${FAKES}:/fakes:ro`, IMAGE, "sleep", "3600"]);
  const id = stdout.trim();
  hosts.push(id);
  await execIn(
    id,
    "mkdir -p /state/running /run/systemd/system && : >/state/calls && printf 'row-before-update\\n' >/state/db",
  );
  const host = {
    exec: (command: string, input?: string) => execIn(id, `PATH=/fakes:$PATH; ${command}`, input),
    write: (path: string, content: string) => execIn(id, `mkdir -p "$(dirname '${path}')" && cat >'${path}'`, content),
    read: async (path: string) => (await execIn(id, `cat '${path}'`)).stdout,
    exists: async (path: string) => (await execIn(id, `test -e '${path}'`)).code === 0,
    mode: async (path: string) => (await execIn(id, `stat -c '%a' '${path}'`)).stdout.trim(),
    env: async () => {
      const text = (await execIn(id, "cat /opt/marquekey/.env")).stdout;
      return Object.fromEntries(
        text
          .split("\n")
          .filter(Boolean)
          .map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)]),
      ) as Record<string, string>;
    },
    async install(script: string | Promise<string>, args = "") {
      await host.write("/install.sh", await script);
      return host.exec(`sh /install.sh ${args}`);
    },
    admin: (args: string, input?: string) => host.exec(`marquekey-admin ${args}`, input),
  };
  return host;
}
