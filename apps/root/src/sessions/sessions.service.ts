import { rootSessions, rootUsers } from "@marquekey/db/root";
import { defineMessage } from "@marquekey/i18n";
import { newId } from "@marquekey/platform/ids";
import { and, eq, lte } from "drizzle-orm";
import { newSessionToken, SESSION_TTL_MS, sha256Hex, verifyPassword } from "../infra/auth.ts";
import type { Deps } from "../infra/context.ts";
import type { Tx } from "../infra/db.ts";
import { AppError } from "../infra/errors.ts";

const NO_USER_HASH = "pbkdf2$600000$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";

export async function createSession(deps: Deps, tx: Tx, userId: string): Promise<string> {
  const token = newSessionToken();
  const now = deps.now();
  await tx.delete(rootSessions).where(and(eq(rootSessions.userId, userId), lte(rootSessions.expiresAt, now)));
  await tx.insert(rootSessions).values({
    id: newId("ses_", now),
    userId,
    tokenHash: sha256Hex(token),
    expiresAt: new Date(now.getTime() + SESSION_TTL_MS),
    createdAt: now,
  });
  return token;
}

export async function signIn(deps: Deps, input: { email: string; password: string }): Promise<string> {
  const [user] = await deps.db.select().from(rootUsers).where(eq(rootUsers.email, input.email));
  const isValid = await verifyPassword(input.password, user?.passwordHash ?? NO_USER_HASH);
  if (!user || !isValid) {
    throw new AppError("credential_invalid", defineMessage("wrong email or password"));
  }
  return deps.db.transaction((tx) => createSession(deps, tx, user.id));
}

export async function signOut(deps: Deps, token: string | undefined): Promise<void> {
  if (!token) {
    return;
  }
  await deps.db.delete(rootSessions).where(eq(rootSessions.tokenHash, sha256Hex(token)));
}
