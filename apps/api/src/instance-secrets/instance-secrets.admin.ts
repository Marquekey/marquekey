import { defineMessage } from "@marquekey/i18n";
import { recordEvent, recordInstanceEvent } from "../audit/audit.service.ts";
import type { AdminCommand, AdminIo } from "../infra/admin.registry.ts";
import type { Deps } from "../infra/context.ts";
import { KeyEncryptionKeys, type SecretScope } from "../infra/crypto.ts";
import { AppError } from "../infra/errors.ts";
import { dataKeysNeedingPrevious, replaceLostDataKey, rewrapDataKeys } from "../infra/kek-rotation.ts";

function scopeOfArgs(args: string[]): SecretScope {
  return args[2] === "--vendor" ? { vendorId: args[3] ?? "" } : "instance";
}

async function recoverDataKey(deps: Deps, args: string[], io: AdminIo) {
  const scope = scopeOfArgs(args);
  const keks = new KeyEncryptionKeys(deps.config.MARQUEKEY_KEK, deps.config.MARQUEKEY_KEK_PREVIOUS);
  const outcomeOf = (checked: Awaited<ReturnType<typeof replaceLostDataKey>>) => {
    if (checked === "opens") {
      throw new AppError("kek_data_key_opens", defineMessage("the active data key opens; nothing was marked"));
    }
    if (checked === "missing") {
      throw new AppError("not_found", defineMessage("there is no active data key for this scope"));
    }
    return checked;
  };
  const planned = outcomeOf(await replaceLostDataKey(deps.db, keks, scope, deps.now(), true));
  if (args.at(-1) !== "--yes") {
    io.err(
      `neither MARQUEKEY_KEK nor MARQUEKEY_KEK_PREVIOUS opens data key version ${planned.lostVersion}; secrets sealed with it stay unreadable. Type yes to mark it lost:`,
    );
    if ((await io.stdin()).trim() !== "yes") {
      throw new AppError("invalid_request", defineMessage("not confirmed; nothing was marked"));
    }
  }
  const done = await deps.db.transaction(async (tx) => {
    const now = deps.now();
    const replaced = outcomeOf(await replaceLostDataKey(tx, keks, scope, now));
    const data = { lostVersion: replaced.lostVersion, version: replaced.version };
    if (scope === "instance") {
      await recordInstanceEvent(tx, { type: "system" }, "data_key.marked_lost", now, { scope: "instance", ...data });
    } else {
      await recordEvent(
        tx,
        { type: "system" },
        { action: "data_key.marked_lost", vendorId: scope.vendorId, at: now, data },
      );
    }
    return replaced;
  });
  io.out(`data key ${done.lostVersion} marked lost; new data key ${done.version} wraps with MARQUEKEY_KEK`);
  io.err("import the .mkroot of each root (or restore its product) and rotate its issuer");
}

const RECOVER_USAGES = [
  "kek recover --instance",
  "kek recover --instance --yes",
  "kek recover --vendor <id>",
  "kek recover --vendor <id> --yes",
];

export const commands: AdminCommand[] = [
  ...RECOVER_USAGES.map((usage) => ({ usage, run: recoverDataKey })),
  {
    usage: "kek rotate",
    run: async (deps, _args, io) => {
      if (!deps.config.MARQUEKEY_KEK_PREVIOUS) {
        throw new AppError("kek_previous_required", defineMessage("MARQUEKEY_KEK_PREVIOUS is not set"));
      }
      const keks = new KeyEncryptionKeys(deps.config.MARQUEKEY_KEK, deps.config.MARQUEKEY_KEK_PREVIOUS);
      const { rewrapped } = await rewrapDataKeys(deps.db, keks);
      io.out(`${rewrapped} data keys wrapped with the new MARQUEKEY_KEK`);
      io.err("take a backup now, then run: marquekey-admin kek rotate --finish");
    },
  },
  {
    usage: "kek rotate --finish",
    run: async (deps, _args, io) => {
      const keks = new KeyEncryptionKeys(deps.config.MARQUEKEY_KEK);
      const pending = await dataKeysNeedingPrevious(deps.db, keks);
      if (pending.length > 0) {
        throw new AppError(
          "kek_rotation_incomplete",
          defineMessage("{count} data keys still need MARQUEKEY_KEK_PREVIOUS; run kek rotate first"),
          { count: pending.length },
        );
      }
      io.out("every data key opens with MARQUEKEY_KEK alone; remove MARQUEKEY_KEK_PREVIOUS and restart");
    },
  },
];
