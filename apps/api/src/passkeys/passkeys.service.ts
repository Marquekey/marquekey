import type { Db } from "@marquekey/db";
import { passkeys } from "@marquekey/db/passkeys";
import { users } from "@marquekey/db/users";
import { defineMessage } from "@marquekey/i18n";
import { and, eq, ne } from "drizzle-orm";
import { recordUserEvent } from "../audit/audit.service.ts";
import type { BaseDeps, Tx } from "../infra/context.ts";
import { AppError } from "../infra/errors.ts";

export async function hasPasskey(db: Db | Tx, userId: string): Promise<boolean> {
  const [found] = await db.select({ id: passkeys.id }).from(passkeys).where(eq(passkeys.userId, userId)).limit(1);
  return Boolean(found);
}

export async function removePasskeys(tx: Tx, userId: string): Promise<number> {
  const removed = await tx.delete(passkeys).where(eq(passkeys.userId, userId)).returning({ id: passkeys.id });
  return removed.length;
}

export async function setPasskeyCounter(db: Db | Tx, passkeyId: string, counter: number): Promise<void> {
  await db.update(passkeys).set({ counter }).where(eq(passkeys.id, passkeyId));
}

export async function assertOwnPasskey(deps: BaseDeps, userId: string, passkeyId: string) {
  const [own] = await deps.db
    .select({ id: passkeys.id })
    .from(passkeys)
    .where(and(eq(passkeys.id, passkeyId), eq(passkeys.userId, userId)));
  if (!own) {
    throw new AppError("invalid_passkey", defineMessage("the passkey was not found"));
  }
}

export async function assertKeepsPasskeyOrTotp(deps: BaseDeps, userId: string, passkeyId: string) {
  await deps.db.transaction(async (tx) => {
    const [user] = await tx
      .select({ twoFactorEnabled: users.twoFactorEnabled })
      .from(users)
      .where(eq(users.id, userId))
      .for("update");
    if (user?.twoFactorEnabled) {
      return;
    }
    const [other] = await tx
      .select({ id: passkeys.id })
      .from(passkeys)
      .where(and(eq(passkeys.userId, userId), ne(passkeys.id, passkeyId)))
      .limit(1);
    if (!other) {
      throw new AppError(
        "second_factor_required",
        defineMessage("set up the authenticator app or another passkey first; the dashboard needs a second factor"),
      );
    }
  });
}

export async function recordPasskeyAdded(deps: BaseDeps, userId: string) {
  await deps.db.transaction((tx) => recordUserEvent(tx, userId, "user.passkey_added", deps.now()));
}

export async function recordPasskeyRemoved(deps: BaseDeps, userId: string) {
  await deps.db.transaction((tx) => recordUserEvent(tx, userId, "user.passkey_removed", deps.now()));
}
