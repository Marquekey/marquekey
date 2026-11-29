import { createDb } from "@marquekey/db";
import { runMigrations } from "@marquekey/db/migrate";
import { type AdminCommand, type AdminIo, discoverAdminCommands } from "./infra/admin.registry.ts";
import { loadConfig } from "./infra/config.ts";
import type { Deps } from "./infra/context.ts";
import { ownerUrl } from "./infra/db.ts";
import { createDeps } from "./infra/deps.ts";

export function findCommand(commands: readonly AdminCommand[], args: readonly string[]): AdminCommand | null {
  return (
    commands.find((candidate) => {
      const words = candidate.usage.split(" ");
      return words.length === args.length && words.every((word, index) => word.startsWith("<") || word === args[index]);
    }) ?? null
  );
}

export function usage(commands: readonly AdminCommand[]): string {
  return `usage: ${commands.map((command) => `marquekey-admin ${command.usage}`).join(" | ")}`;
}

export async function runCommand(
  deps: Deps | null,
  args: string[],
  io: AdminIo,
  commands: readonly AdminCommand[],
): Promise<number> {
  const command = findCommand(commands, args);
  if (!command) {
    io.err(usage(commands));
    return 2;
  }
  try {
    if (command.needs === "nothing") {
      await command.run(null, args, io);
    } else if (deps) {
      await command.run(deps, args, io);
    } else {
      throw new Error(`marquekey-admin ${command.usage} needs the database`);
    }
    return 0;
  } catch (error) {
    io.err(error instanceof Error ? error.message : String(error));
    return 1;
  }
}

export async function runAdmin(args: string[], io: AdminIo, env: Record<string, string | undefined> = process.env) {
  const commands = await discoverAdminCommands();
  const command = findCommand(commands, args);
  if (!command) {
    io.err(usage(commands));
    return 2;
  }
  if (command.needs === "nothing") {
    return runCommand(null, args, io, commands);
  }
  const config = loadConfig(env);
  if (command.needs !== "database") {
    await runMigrations(ownerUrl(config));
  }
  const { db, close } = createDb(ownerUrl(config), { max: 1 });
  try {
    return await runCommand(createDeps(config, db, { log: (event) => io.err(event) }), args, io, commands);
  } finally {
    await close();
  }
}
