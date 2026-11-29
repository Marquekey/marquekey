import { expect, test } from "bun:test";
import { invitations } from "@marquekey/db/invitations";
import { sessions } from "@marquekey/db/sessions";
import { fixtureId, seededRandom } from "@marquekey/db/testing/fixtures";
import { verifications } from "@marquekey/db/users";
import { newId } from "@marquekey/platform/ids";
import { hashSecret } from "@marquekey/platform/secrets";
import { addDays } from "@marquekey/platform/time";
import { eq } from "drizzle-orm";
import { useHarness } from "../infra/testing.ts";
import { purgeExpiredAuth } from "./sessions.tasks.ts";

const random = seededRandom("sessions-tasks");
const vendorId = fixtureId(random, "ven_");
const harness = useHarness("sessions_tasks");

test("the daily purge deletes sessions, checks and invitations closed longer than the retention and keeps the rest", async () => {
  const user = await harness.createUser({ vendorId, role: "owner" });
  const now = harness.clock.now();
  const old = addDays(now, -40);
  const recent = addDays(now, -5);
  const future = addDays(now, 1);
  const session = (expiresAt: Date) => ({
    id: newId("ses_", now),
    token: `t-${random.bytes(8).join("")}`,
    userId: user.userId,
    vendorId,
    expiresAt,
    authMethod: "password" as const,
    authenticatedAt: old,
    lastActiveAt: old,
  });
  const oldSession = session(old);
  const recentSession = session(recent);
  const liveSession = session(future);
  await harness.db.insert(sessions).values([oldSession, recentSession, liveSession]);
  const check = (identifier: string, expiresAt: Date) => ({
    id: newId("vrf_", now),
    identifier,
    value: "v",
    expiresAt,
  });
  await harness.db
    .insert(verifications)
    .values([check("old-check", old), check("recent-check", recent), check("live-check", future)]);
  const invitation = (email: string, fields: Partial<typeof invitations.$inferInsert>) => ({
    id: newId("inv_", now),
    vendorId,
    email,
    role: "viewer" as const,
    tokenHash: hashSecret(email),
    invitedBy: user.userId,
    expiresAt: future,
    ...fields,
  });
  await harness.db
    .insert(invitations)
    .values([
      invitation("expired-old@x.test", { expiresAt: old }),
      invitation("revoked-old@x.test", { revokedAt: old }),
      invitation("accepted-old@x.test", { acceptedAt: old }),
      invitation("revoked-recent@x.test", { revokedAt: recent }),
      invitation("pending@x.test", {}),
    ]);
  const removed = await purgeExpiredAuth(harness.deps);
  expect(removed).toEqual({ sessions: 1, verifications: 1, invitations: 3 });
  const left = await harness.db.select({ id: sessions.id }).from(sessions).where(eq(sessions.userId, user.userId));
  expect(left.map((row) => row.id).sort()).toEqual([recentSession.id, liveSession.id].sort());
  const emails = (await harness.db.select({ email: invitations.email }).from(invitations)).map((row) => row.email);
  expect(emails.sort()).toEqual(["pending@x.test", "revoked-recent@x.test"]);
});
