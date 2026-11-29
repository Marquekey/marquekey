import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const PACKAGE_DIR = dirname(dirname(fileURLToPath(import.meta.url)));
const VECTORS = join(PACKAGE_DIR, "../format/vectors/v1");
const CHROMIUM = process.env.MARQUEKEY_CHROMIUM ?? "";
const WITHOUT_MLDSA = `<script>
const importKey = crypto.subtle.importKey.bind(crypto.subtle);
crypto.subtle.importKey = (format, data, algorithm, ...rest) =>
  (algorithm?.name ?? algorithm) === "ML-DSA-65"
    ? Promise.reject(new DOMException("Unrecognized algorithm name", "NotSupportedError"))
    : importKey(format, data, algorithm, ...rest);
</script>`;

let work: string;
let bundle: string;
let vectors: string;

beforeAll(async () => {
  if (CHROMIUM === "") {
    return;
  }
  work = await mkdtemp(join(tmpdir(), "marquekey-browser-"));
  execFileSync(
    "bun",
    [
      "build",
      "src/testing/browser-check.ts",
      "--target=browser",
      "--format=esm",
      `--outfile=${join(work, "check.js")}`,
    ],
    { cwd: PACKAGE_DIR, stdio: "ignore" },
  );
  bundle = await readFile(join(work, "check.js"), "utf8");
  const index = JSON.parse(await readFile(join(VECTORS, "index.json"), "utf8")) as { vectors: { file: string }[] };
  const all = await Promise.all(index.vectors.map((entry) => readFile(join(VECTORS, entry.file), "utf8")));
  vectors = `[${all.join(",")}]`;
});

afterAll(async () => {
  if (work !== undefined) {
    await rm(work, { recursive: true, force: true });
  }
});

function pageOf(withoutMldsa: boolean): string {
  return `<!doctype html><html><head>${withoutMldsa ? WITHOUT_MLDSA : ""}<script type="module" src="/check.js"></script></head><body></body></html>`;
}

async function runInChromium(withoutMldsa: boolean): Promise<Record<string, unknown>> {
  let browser: ChildProcess | undefined;
  let server: Server | undefined;
  try {
    return await new Promise((resolve, reject) => {
      const listening = createServer((request, response) => {
        if (request.method === "POST" && request.url === "/result") {
          const chunks: Buffer[] = [];
          request.on("data", (chunk: Buffer) => chunks.push(chunk));
          request.on("end", () => {
            response.end();
            resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
          });
          return;
        }
        const bodies: Record<string, [string, string]> = {
          "/": ["text/html", pageOf(withoutMldsa)],
          "/check.js": ["text/javascript", bundle],
          "/vectors.json": ["application/json", vectors],
        };
        const [type, body] = bodies[request.url ?? ""] ?? ["text/plain", ""];
        response.writeHead(body === "" ? 404 : 200, { "content-type": type }).end(body);
      });
      server = listening;
      listening.listen(0, "127.0.0.1", () => {
        const { port } = listening.address() as AddressInfo;
        browser = spawn(CHROMIUM, ["--headless", "--disable-gpu", "--no-first-run", `http://127.0.0.1:${port}/`], {
          stdio: "ignore",
        });
        browser.on("error", reject);
      });
    });
  } finally {
    browser?.kill();
    server?.closeAllConnections();
    server?.close();
  }
}

describe("a browser bundle of the SDK verifies licenses (PQ S8, test 18)", () => {
  test.skipIf(CHROMIUM === "")(
    "with the browser's WebCrypto ML-DSA-65",
    async () => {
      const result = await runInChromium(false);
      expect(result.webCrypto).toBe(true);
      expect(result.vectors).toMatchObject({ failed: [] });
      expect((result.vectors as { checked: number }).checked).toBeGreaterThan(100);
      expect(result.license).toEqual({ state: "valid", features: ["sso"] });
    },
    300_000,
  );

  test.skipIf(CHROMIUM === "")(
    "in a browser without ML-DSA-65, with the noble adapter",
    async () => {
      const result = await runInChromium(true);
      expect(result.webCrypto).toBe(false);
      expect(result.vectors).toMatchObject({ failed: [] });
      expect((result.vectors as { checked: number }).checked).toBeGreaterThan(100);
      expect(result.license).toEqual({ state: "valid", features: ["sso"] });
    },
    300_000,
  );
});
