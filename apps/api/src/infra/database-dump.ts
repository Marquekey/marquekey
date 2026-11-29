import { type ChildProcess, spawn } from "node:child_process";
import { Writable } from "node:stream";
import { webStream } from "./files.ts";

export interface DumpRun {
  stream: ReadableStream<Uint8Array>;
  done: Promise<void>;
}

export interface DatabaseDumper {
  dump: (databaseUrl: string, timeoutMs: number) => DumpRun;
  restore: (
    databaseUrl: string,
    source: ReadableStream<Uint8Array>,
    timeoutMs: number,
    epilogue: string,
  ) => Promise<void>;
}

export type PgTool = "pg_dump" | "pg_restore" | "psql";

export interface PgInvocation {
  command: string;
  args: string[];
  env: Record<string, string>;
}

export type PgLauncher = (tool: PgTool, args: string[], env: Record<string, string>) => PgInvocation;

const CREDENTIALS = /^(postgres(?:ql)?:\/\/)([^:@/]*)(?::([^@/]*))?@(.*)$/;
const STDERR_KEEP = 4000;
const STDERR_SHOWN = 500;

export const DUMP_ARGS = ["--format=custom", "--no-owner", "--no-privileges"] as const;
export const RESTORE_ARGS = ["--no-owner", "--no-privileges", "--exit-on-error", "--file=-"] as const;
export const APPLY_ARGS = ["--no-psqlrc", "--quiet", "--single-transaction", "--set=ON_ERROR_STOP=1"] as const;
export const RESTORED_SCHEMAS = ["public", "pgboss", "drizzle"] as const;

export const RESTORE_PRELUDE = `${RESTORED_SCHEMAS.map((schema) => `drop schema if exists ${schema} cascade;`).join("\n")}
create schema public;
`;

export function splitPassword(databaseUrl: string): { url: string; password: string | null } {
  const match = databaseUrl.match(CREDENTIALS);
  if (!match) {
    return { url: databaseUrl, password: null };
  }
  const [, scheme, user, password, rest] = match;
  return {
    url: `${scheme}${user}@${rest}`,
    password: password === undefined ? null : decodeURIComponent(password),
  };
}

export const localLauncher: PgLauncher = (tool, args, env) => ({
  command: tool,
  args,
  env: { PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin", ...env },
});

const STDIO: Record<PgTool, ["ignore" | "pipe", "ignore" | "pipe", "pipe"]> = {
  pg_dump: ["ignore", "pipe", "pipe"],
  pg_restore: ["pipe", "pipe", "pipe"],
  psql: ["pipe", "ignore", "pipe"],
};

function run(
  launcher: PgLauncher,
  tool: PgTool,
  databaseUrl: string | null,
  args: readonly string[],
  timeoutMs: number,
) {
  const { url, password } = databaseUrl === null ? { url: null, password: null } : splitPassword(databaseUrl);
  const invocation = launcher(
    tool,
    url === null ? [...args] : [...args, `--dbname=${url}`],
    password === null ? {} : { PGPASSWORD: password },
  );
  const child: ChildProcess = spawn(invocation.command, invocation.args, {
    env: invocation.env,
    stdio: STDIO[tool],
    timeout: timeoutMs,
  });
  let stderr = "";
  child.stderr?.on("data", (chunk: Buffer) => {
    stderr = (stderr + chunk.toString("utf8")).slice(-STDERR_KEEP);
  });
  const done = new Promise<void>((resolve, reject) => {
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) {
        resolve();
        return;
      }
      const detail = stderr.trim().split("\n").slice(-3).join(" ").slice(0, STDERR_SHOWN);
      reject(new Error(`${tool} exited with ${code ?? "a signal"}${detail ? `: ${detail}` : ""}`));
    });
  });
  return { child, done };
}

export function pgDumper(launcher: PgLauncher = localLauncher): DatabaseDumper {
  return {
    dump(databaseUrl, timeoutMs) {
      const { child, done } = run(launcher, "pg_dump", databaseUrl, DUMP_ARGS, timeoutMs);
      return { stream: webStream(child.stdout as NodeJS.ReadableStream), done };
    },
    async restore(databaseUrl, source, timeoutMs, epilogue) {
      const convert = run(launcher, "pg_restore", null, RESTORE_ARGS, timeoutMs);
      const apply = run(launcher, "psql", databaseUrl, APPLY_ARGS, timeoutMs);
      const sql = apply.child.stdin as Writable;
      sql.on("error", () => {});
      sql.write(RESTORE_PRELUDE);
      const converted = convert.child.stdout as NodeJS.ReadableStream;
      converted.pipe(sql, { end: false });
      converted.on("end", () => sql.end(`\n${epilogue}\n`));
      await Promise.all([
        source.pipeTo(Writable.toWeb(convert.child.stdin as Writable)),
        convert.done.catch((error: unknown) => {
          sql.destroy();
          throw error;
        }),
        apply.done,
      ]);
    },
  };
}

export const pgTools = pgDumper();

export function sqlLiteral(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}
