import { rootUsers } from "@marquekey/db/root";
import { defineMessage } from "@marquekey/i18n";
import { newId } from "@marquekey/platform/ids";
import { count, sql } from "drizzle-orm";
import { hashPassword } from "../infra/auth.ts";
import type { Deps } from "../infra/context.ts";
import { AppError } from "../infra/errors.ts";
import { createSession } from "../sessions/sessions.service.ts";

export async function setupStatus(deps: Deps): Promise<{ isComplete: boolean }> {
  const [row] = await deps.db.select({ n: count() }).from(rootUsers);
  return { isComplete: (row?.n ?? 0) > 0 };
}

export async function completeSetup(
  deps: Deps,
  input: { email: string; password: string },
): Promise<{ token: string; email: string }> {
  const passwordHash = await hashPassword(input.password);
  return deps.db.transaction(async (tx) => {
    await tx.execute(sql`lock table users in exclusive mode`);
    const [existing] = await tx.select({ id: rootUsers.id }).from(rootUsers).limit(1);
    if (existing) {
      throw new AppError("setup_completed", defineMessage("the owner of the root app already exists"));
    }
    const now = deps.now();
    const id = newId("usr_", now);
    await tx.insert(rootUsers).values({ id, email: input.email, passwordHash, createdAt: now });
    return { token: await createSession(deps, tx, id), email: input.email };
  });
}
