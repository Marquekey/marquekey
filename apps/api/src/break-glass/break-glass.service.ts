import { type BreakGlassLevel, breakGlass } from "@marquekey/db/break-glass";
import { users } from "@marquekey/db/users";
import { isNotDeletedVendor, vendors } from "@marquekey/db/vendors";
import { defineMessage } from "@marquekey/i18n";
import { newId } from "@marquekey/platform/ids";
import { addMinutes } from "@marquekey/platform/time";
import { and, desc, eq, gt, isNull } from "drizzle-orm";
import { recordEvent } from "../audit/audit.service.ts";
import type { BaseDeps, Session, Tx } from "../infra/context.ts";
import { AppError } from "../infra/errors.ts";
import { afterPosition, type Keyset, orderOf, type PageRequest, pageWindow, toPage } from "../infra/pagination.ts";
import { readSettings } from "../infra/settings.ts";
import { emitNotice } from "../notifications/notifications.service.ts";
import { assertOperatorReauthenticated } from "../sessions/sessions.service.ts";

const BREAK_GLASS_ORDER: Keyset = { sort: breakGlass.createdAt, id: breakGlass.id, direction: "desc" };

type GrantRow = typeof breakGlass.$inferSelect;

function grantView(grant: GrantRow, user: { id: string; email: string }, now: Date) {
  return {
    id: grant.id,
    user,
    level: grant.level,
    reason: grant.reason,
    expiresAt: grant.expiresAt.toISOString(),
    revokedAt: grant.revokedAt?.toISOString() ?? null,
    createdAt: grant.createdAt.toISOString(),
    isActive: !grant.revokedAt && grant.expiresAt > now,
  };
}

async function recordOnEveryVendor(
  tx: Tx,
  userId: string,
  event: { action: "break_glass.opened" | "break_glass.revoked"; at: Date; data: Record<string, unknown> },
) {
  const rows = await tx.select({ id: vendors.id }).from(vendors).where(isNotDeletedVendor);
  for (const vendor of rows) {
    await recordEvent(tx, { type: "user", id: userId }, { ...event, vendorId: vendor.id });
  }
  return rows.map((vendor) => vendor.id);
}

export async function findUsableGrant(deps: BaseDeps, session: Session) {
  if (session.kind !== "web" || !session.user.isInstanceOperator || !session.secondFactorAt) {
    return null;
  }
  const [grant] = await deps.db
    .select({ id: breakGlass.id, level: breakGlass.level })
    .from(breakGlass)
    .where(
      and(eq(breakGlass.userId, session.userId), isNull(breakGlass.revokedAt), gt(breakGlass.expiresAt, deps.now())),
    )
    .orderBy(desc(breakGlass.expiresAt))
    .limit(1);
  return grant ?? null;
}

export async function listBreakGlass(deps: BaseDeps, request: PageRequest) {
  const window = await pageWindow(deps.db, request, "bgl_");
  const rows = await deps.db
    .select({ grant: breakGlass, user: { id: users.id, email: users.email } })
    .from(breakGlass)
    .innerJoin(users, eq(users.id, breakGlass.userId))
    .where(afterPosition(window, BREAK_GLASS_ORDER))
    .orderBy(...orderOf(BREAK_GLASS_ORDER))
    .limit(window.limit + 1);
  const now = deps.now();
  return toPage(
    rows,
    window,
    (row) => ({ key: row.grant.createdAt, id: row.grant.id }),
    (row) => grantView(row.grant, row.user, now),
  );
}

export async function openBreakGlass(
  deps: BaseDeps,
  session: Session,
  input: { level: BreakGlassLevel; reason: string; minutes: number },
) {
  await assertOperatorReauthenticated(deps, session);
  const limits = await readSettings(deps.db, ["breakGlass.maxMinutes", "breakGlass.reasonMinLength"]);
  const maxMinutes = limits["breakGlass.maxMinutes"];
  const minLength = limits["breakGlass.reasonMinLength"];
  if (input.reason.length < minLength) {
    throw new AppError(
      "invalid_request",
      defineMessage("reason: write at least {minLength} characters"),
      {
        minLength,
      },
      { setting: "reason" },
    );
  }
  if (input.minutes > maxMinutes) {
    throw new AppError(
      "invalid_request",
      defineMessage("minutes: break-glass access lasts at most {maxMinutes} minutes"),
      {
        maxMinutes,
      },
      { setting: "minutes" },
    );
  }
  const now = deps.now();
  return deps.db.transaction(async (tx) => {
    const [grant] = await tx
      .insert(breakGlass)
      .values({
        id: newId("bgl_", now),
        userId: session.userId,
        level: input.level,
        reason: input.reason,
        expiresAt: addMinutes(now, input.minutes),
        createdAt: now,
      })
      .returning();
    if (!grant) {
      throw new AppError("internal_error", defineMessage("the break-glass grant was not created"));
    }
    const vendorIds = await recordOnEveryVendor(tx, session.userId, {
      action: "break_glass.opened",
      at: now,
      data: { grantId: grant.id, level: grant.level, reason: grant.reason, expiresAt: grant.expiresAt.toISOString() },
    });
    for (const vendorId of vendorIds) {
      await emitNotice(tx, {
        type: "break_glass.opened",
        vendorId,
        resellerId: null,
        mode: null,
        severity: "warning",
        subject: { type: "user", ref: session.userId, name: session.user.email },
        dedupeKey: `break_glass.opened:${grant.id}`,
        data: {
          grantId: grant.id,
          level: grant.level,
          reason: grant.reason,
          minutes: Math.round((grant.expiresAt.getTime() - now.getTime()) / 60_000),
        },
        at: now,
      });
    }
    return grantView(grant, { id: session.userId, email: session.user.email }, now);
  });
}

export async function revokeBreakGlass(deps: BaseDeps, session: Session, grantId: string) {
  await deps.db.transaction(async (tx) => {
    const [grant] = await tx.select().from(breakGlass).where(eq(breakGlass.id, grantId)).for("update");
    if (!grant) {
      throw new AppError("not_found", defineMessage("break-glass grant not found"));
    }
    const now = deps.now();
    if (grant.revokedAt || grant.expiresAt <= now) {
      return;
    }
    await tx.update(breakGlass).set({ revokedAt: now }).where(eq(breakGlass.id, grant.id));
    await recordOnEveryVendor(tx, session.userId, {
      action: "break_glass.revoked",
      at: now,
      data: { grantId: grant.id, level: grant.level },
    });
  });
  return { status: true as const };
}
