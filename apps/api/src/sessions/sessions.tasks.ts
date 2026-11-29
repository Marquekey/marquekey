import { invitations } from "@marquekey/db/invitations";
import { sessions } from "@marquekey/db/sessions";
import { verifications } from "@marquekey/db/users";
import { addDays } from "@marquekey/platform/time";
import { and, isNull, lte, or } from "drizzle-orm";
import type { BaseDeps } from "../infra/context.ts";
import { instanceSetting } from "../infra/settings.ts";

export async function purgeExpiredAuth(deps: BaseDeps) {
  const cutoff = addDays(deps.now(), -(await instanceSetting(deps.db, "auth.expiredRetentionDays")));
  return deps.db.transaction(async (tx) => {
    const removedSessions = await tx
      .delete(sessions)
      .where(lte(sessions.expiresAt, cutoff))
      .returning({ id: sessions.id });
    const removedVerifications = await tx
      .delete(verifications)
      .where(lte(verifications.expiresAt, cutoff))
      .returning({ id: verifications.id });
    const removedInvitations = await tx
      .delete(invitations)
      .where(
        or(
          lte(invitations.acceptedAt, cutoff),
          lte(invitations.revokedAt, cutoff),
          and(isNull(invitations.acceptedAt), isNull(invitations.revokedAt), lte(invitations.expiresAt, cutoff)),
        ),
      )
      .returning({ id: invitations.id });
    return {
      sessions: removedSessions.length,
      verifications: removedVerifications.length,
      invitations: removedInvitations.length,
    };
  });
}

export const tasks = (deps: BaseDeps) => ({ "auth.purge": { run: () => purgeExpiredAuth(deps) } });
