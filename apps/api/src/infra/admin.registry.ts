import type { Deps } from "./context.ts";
import { discoverExport } from "./discovery.ts";

export interface AdminIo {
  out: (line: string) => void;
  err: (line: string) => void;
  stdin: () => Promise<string>;
}

export interface ConnectedCommand {
  usage: string;
  needs?: "migrations" | "database";
  run: (deps: Deps, args: string[], io: AdminIo) => Promise<void>;
}

export interface OfflineCommand {
  usage: string;
  needs: "nothing";
  run: (deps: null, args: string[], io: AdminIo) => Promise<void>;
}

export type AdminCommand = ConnectedCommand | OfflineCommand;

const SOURCE_ROOT = new URL("../", import.meta.url);

function isCommands(value: unknown): value is AdminCommand[] {
  return (
    Array.isArray(value) &&
    value.every((command) => typeof command?.usage === "string" && typeof command?.run === "function")
  );
}

export async function discoverAdminCommands(root: URL = SOURCE_ROOT): Promise<AdminCommand[]> {
  const commands: AdminCommand[] = [];
  for (const { file, value } of await discoverExport(root, ".admin.ts", "commands", isCommands)) {
    for (const command of value) {
      if (commands.some((other) => other.usage === command.usage)) {
        throw new Error(`${file} declares the admin command ${command.usage} twice`);
      }
      commands.push(command);
    }
  }
  return commands;
}
