import { instanceRecoveryKeys } from "@marquekey/db/instance-backups";
import { users } from "@marquekey/db/users";
import { defineMessage } from "@marquekey/i18n";
import { newId } from "@marquekey/platform/ids";
import { and, desc, eq, isNull } from "drizzle-orm";
import { recordInstanceEvent } from "../audit/audit.service.ts";
import type { Actor, BaseDeps, Deps, Session, Tx } from "../infra/context.ts";
import type { Executor } from "../infra/crypto.ts";
import { AppError } from "../infra/errors.ts";
import { enqueueEmail } from "../infra/mailer.ts";
import { assertOperatorReauthenticated } from "../sessions/sessions.service.ts";
import { dashboardLink } from "../users/users.service.ts";
import { recoveryKeyFingerprint } from "./instance-backups.age.ts";

type KeyRow = typeof instanceRecoveryKeys.$inferSelect;

function manifestKeyAad(id: string) {
  return `instance_recovery_keys:${id}:manifest_key`;
}

export function openManifestKey(db: Executor, deps: Pick<Deps, "secrets">, key: Pick<KeyRow, "id" | "manifestKeyEnc">) {
  return deps.secrets.open(db, "instance", key.manifestKeyEnc, manifestKeyAad(key.id));
}

export async function activeRecoveryKey(db: Executor): Promise<KeyRow | null> {
  const [row] = await db.select().from(instanceRecoveryKeys).where(eq(instanceRecoveryKeys.status, "active"));
  return row ?? null;
}

export async function getRecoveryKey(deps: Pick<BaseDeps, "db">) {
  const active = await activeRecoveryKey(deps.db);
  const [retired] = await deps.db
    .select({ id: instanceRecoveryKeys.id })
    .from(instanceRecoveryKeys)
    .where(eq(instanceRecoveryKeys.status, "retired"))
    .orderBy(desc(instanceRecoveryKeys.createdAt))
    .limit(1);
  return {
    id: active?.id ?? null,
    recipient: active?.recipient ?? null,
    fingerprint: active ? recoveryKeyFingerprint(active.recipient) : null,
    createdAt: active?.createdAt.toISOString() ?? null,
    hasRetired: Boolean(retired),
  };
}

async function notifyOperators(tx: Tx, deps: Deps, fingerprint: string) {
  const operators = await tx
    .select({ email: users.email, locale: users.locale })
    .from(users)
    .where(and(eq(users.isInstanceOperator, true), isNull(users.deactivatedAt)));
  for (const operator of operators) {
    await enqueueEmail(tx, deps, {
      to: operator.email,
      locale: operator.locale,
      vendor: null,
      subject: defineMessage("The recovery key of the instance changed"),
      lines: [
        defineMessage("New backups are encrypted to the recovery key with fingerprint {fingerprint}."),
        defineMessage("Earlier backups still need the earlier key. If you did not change it, review the instance now."),
      ],
      values: { fingerprint },
      action: {
        label: defineMessage("Open backups"),
        url: dashboardLink(deps.config.MARQUEKEY_PUBLIC_URL, "/organization/backups", {}),
      },
    });
  }
}

export async function setRecoveryKey(deps: Deps, session: Session, input: { recipient: string; manifestKey: string }) {
  await assertOperatorReauthenticated(deps, session);
  return installRecoveryKey(deps, { type: "user", id: session.userId }, input);
}

export async function installRecoveryKey(deps: Deps, actor: Actor, input: { recipient: string; manifestKey: string }) {
  const now = deps.now();
  const id = newId("rck_", now);
  await deps.db.transaction(async (tx: Tx) => {
    const [reused] = await tx
      .select({ id: instanceRecoveryKeys.id })
      .from(instanceRecoveryKeys)
      .where(eq(instanceRecoveryKeys.recipient, input.recipient));
    if (reused) {
      throw new AppError(
        "invalid_request",
        defineMessage("recipient: generate a new recovery key"),
        {},
        { setting: "recipient" },
      );
    }
    const retired = await tx
      .update(instanceRecoveryKeys)
      .set({ status: "retired" })
      .where(eq(instanceRecoveryKeys.status, "active"))
      .returning();
    await tx.insert(instanceRecoveryKeys).values({
      id,
      recipient: input.recipient,
      status: "active",
      manifestKeyEnc: await deps.secrets.seal(tx, "instance", input.manifestKey, manifestKeyAad(id)),
      createdBy: actor.type === "user" ? actor.id : null,
      createdAt: now,
    });
    await recordInstanceEvent(tx, actor, "instance_recovery_key.created", now, {
      id,
      fingerprint: recoveryKeyFingerprint(input.recipient),
    });
    await notifyOperators(tx, deps, recoveryKeyFingerprint(input.recipient));
    for (const key of retired) {
      await recordInstanceEvent(tx, actor, "instance_recovery_key.retired", now, {
        id: key.id,
        fingerprint: recoveryKeyFingerprint(key.recipient),
      });
    }
  });
  return getRecoveryKey(deps);
}
