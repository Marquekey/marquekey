import { spawn } from "node:child_process";
import { mkdtemp, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import nodemailer from "nodemailer";
import { messageOf, type OutgoingMail } from "../mail-transport.ts";
import type { HostApps } from "../static.ts";

const PROBLEM_TYPE = "application/problem+json";
const PROBLEM_DOC_URL = "docUrl";

export const BUILD_TIMEOUT = 600_000;

export interface Built {
  roots: HostApps;
  files: Record<keyof HostApps, string[]>;
}

async function buildApp(app: keyof HostApps): Promise<string> {
  const outDir = await mkdtemp(join(tmpdir(), `whitelabel-${app}-`));
  const child = spawn("bun", ["run", "vite", "build", "--outDir", outDir, "--emptyOutDir", "--logLevel", "error"], {
    cwd: fileURLToPath(new URL(`../../../../${app}`, import.meta.url)),
    env: { ...process.env, NODE_ENV: "production" },
    stdio: "inherit",
  });
  const code = await new Promise<number | null>((resolve, reject) => {
    child.on("error", reject);
    child.on("exit", resolve);
  });
  if (code !== 0) {
    throw new Error(`the build of ${app} failed`);
  }
  return outDir;
}

export async function filesOf(root: string): Promise<string[]> {
  const entries = await readdir(root, { recursive: true, withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name).slice(root.length + 1))
    .sort();
}

export async function buildHostApps(): Promise<Built> {
  const [store, portal] = await Promise.all([buildApp("store"), buildApp("portal")]);
  return { roots: { store, portal }, files: { store: await filesOf(store), portal: await filesOf(portal) } };
}

function excerpt(pattern: RegExp, text: string): string {
  const at = text.search(pattern);
  return text.slice(Math.max(0, at - 40), at + 50).replaceAll(/\s+/g, " ");
}

export function textFindings(pattern: RegExp, where: string, text: string): string[] {
  return pattern.test(text) ? [`${where}: ...${excerpt(pattern, text)}...`] : [];
}

export function headerFindings(pattern: RegExp, where: string, headers: Headers): string[] {
  const findings: string[] = [];
  headers.forEach((value, name) => {
    findings.push(...textFindings(pattern, `${where} header`, `${name}: ${value}`));
  });
  return findings;
}

export function shownBody(contentType: string, text: string): string {
  if (!contentType.startsWith(PROBLEM_TYPE)) {
    return text;
  }
  const problem = JSON.parse(text) as Record<string, unknown>;
  return JSON.stringify(Object.fromEntries(Object.entries(problem).filter(([key]) => key !== PROBLEM_DOC_URL)));
}

export async function rawMessage(sent: OutgoingMail): Promise<string> {
  const transport = nodemailer.createTransport({ streamTransport: true, buffer: true });
  const info = await transport.sendMail(messageOf(sent));
  return Buffer.from(info.message as Buffer).toString("latin1");
}

export function mailFindings(pattern: RegExp, sent: OutgoingMail, raw: string): string[] {
  const where = `email "${sent.subject}" to ${sent.to}`;
  return [
    ...textFindings(pattern, `${where} headers`, raw.split(/\r?\n\r?\n/)[0] ?? ""),
    ...textFindings(pattern, `${where} message id`, sent.messageId),
    ...textFindings(pattern, `${where} from`, `${sent.from.name} <${sent.from.address}>`),
    ...textFindings(pattern, `${where} reply-to`, sent.replyTo ?? ""),
    ...textFindings(pattern, `${where} subject`, sent.subject),
    ...textFindings(pattern, `${where} text`, sent.text),
    ...textFindings(pattern, `${where} html`, sent.html),
  ];
}
