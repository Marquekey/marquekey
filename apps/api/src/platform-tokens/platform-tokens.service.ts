import { platformTokens } from "@marquekey/db/platform-tokens";
import { users } from "@marquekey/db/users";
import { defineMessage } from "@marquekey/i18n";
import { newId } from "@marquekey/platform/ids";
import { generateSecret, hashSecret } from "@marquekey/platform/secrets";
import { ACTIVITY_RESOLUTION_SECONDS, addDays, secondsSince } from "@marquekey/platform/time";
import { and, eq, gt, isNull } from "drizzle-orm";
import { recordUserEvent } from "../audit/audit.service.ts";
import type { BaseDeps, Session } from "../infra/context.ts";
import { AppError } from "../infra/errors.ts";
import { afterPosition, type Keyset, orderOf, type PageRequest, pageWindow, toPage } from "../infra/pagination.ts";

import { instanceSetting } from "../infra/settings.ts";
import { assertOperatorReauthenticated } from "../sessions/sessions.service.ts";

const PLATFORM_TOKENS_ORDER: Keyset = { sort: platformTokens.createdAt, id: platformTokens.id, direction: "desc" };

const TOKEN_PREFIX = "mk_pt_";
const VISIBLE_PREFIX_LENGTH = 4;

function invalidToken() {
  return new AppError(
    "credential_invalid",
    defineMessage("send a valid platform token as Authorization: Bearer mk_pt_..."),
  );
}

export async function authenticatePlatformToken(deps: BaseDeps, token: string) {
  if (!token.startsWith(TOKEN_PREFIX)) {
    throw invalidToken();
  }
  const now = deps.now();
  const [found] = await deps.db
    .select({ id: platformTokens.id, createdBy: platformTokens.createdBy, lastUsedAt: platformTokens.lastUsedAt })
    .from(platformTokens)
    .innerJoin(
      users,
      and(eq(users.id, platformTokens.createdBy), eq(users.isInstanceOperator, true), isNull(users.deactivatedAt)),
    )
    .where(
      and(
        eq(platformTokens.tokenHash, hashSecret(token)),
        isNull(platformTokens.revokedAt),
        gt(platformTokens.expiresAt, now),
      ),
    );
  if (!found) {
    throw invalidToken();
  }
  if (!found.lastUsedAt || secondsSince(found.lastUsedAt, now) >= ACTIVITY_RESOLUTION_SECONDS) {
    await deps.db.update(platformTokens).set({ lastUsedAt: now }).where(eq(platformTokens.id, found.id));
  }
  return { id: found.id, createdBy: found.createdBy };
}

function platformTokenView(
  token: typeof platformTokens.$inferSelect,
  creator: { id: string; email: string; name: string } | null,
  now: Date,
) {
  let status: "active" | "expired" | "revoked" = token.expiresAt > now ? "active" : "expired";
  if (token.revokedAt) {
    status = "revoked";
  }
  return {
    id: token.id,
    name: token.name,
    prefix: token.tokenPrefix,
    status,
    createdBy: creator,
    createdAt: token.createdAt.toISOString(),
    expiresAt: token.expiresAt.toISOString(),
    lastUsedAt: token.lastUsedAt?.toISOString() ?? null,
    revokedAt: token.revokedAt?.toISOString() ?? null,
  };
}

export async function listPlatformTokens(deps: BaseDeps, request: PageRequest) {
  const window = await pageWindow(deps.db, request, "ptk_");
  const now = deps.now();
  const rows = await deps.db
    .select({ token: platformTokens, creator: { id: users.id, email: users.email, name: users.name } })
    .from(platformTokens)
    .leftJoin(users, eq(users.id, platformTokens.createdBy))
    .where(afterPosition(window, PLATFORM_TOKENS_ORDER))
    .orderBy(...orderOf(PLATFORM_TOKENS_ORDER))
    .limit(window.limit + 1);
  return toPage(
    rows,
    window,
    ({ token }) => ({ key: token.createdAt, id: token.id }),
    ({ token, creator }) => platformTokenView(token, creator, now),
  );
}

export async function createPlatformToken(
  deps: BaseDeps,
  session: Session,
  input: { name: string; expiresInDays: number },
) {
  await assertOperatorReauthenticated(deps, session);
  const maxDays = await instanceSetting(deps.db, "platformTokens.maxDays");
  if (input.expiresInDays > maxDays) {
    throw new AppError(
      "invalid_request",
      defineMessage("expiresInDays: a platform token lasts at most {maxDays} days"),
      {
        maxDays,
      },
      { setting: "expiresInDays" },
    );
  }
  const now = deps.now();
  const secret = generateSecret(TOKEN_PREFIX);
  const row = {
    id: newId("ptk_", now),
    createdBy: session.userId,
    name: input.name,
    tokenHash: hashSecret(secret),
    tokenPrefix: secret.slice(0, TOKEN_PREFIX.length + VISIBLE_PREFIX_LENGTH),
    expiresAt: addDays(now, input.expiresInDays),
    lastUsedAt: null,
    revokedAt: null,
    createdAt: now,
  };
  await deps.db.transaction(async (tx) => {
    await tx.insert(platformTokens).values(row);
    await recordUserEvent(tx, session.userId, "platform_token.created", now, { tokenId: row.id });
  });
  const creator = { id: session.userId, email: session.user.email, name: session.user.name };
  return { token: platformTokenView(row, creator, now), secret };
}

export async function revokePlatformToken(deps: BaseDeps, session: Session, id: string) {
  const now = deps.now();
  await deps.db.transaction(async (tx) => {
    const [row] = await tx
      .update(platformTokens)
      .set({ revokedAt: now })
      .where(and(eq(platformTokens.id, id), isNull(platformTokens.revokedAt)))
      .returning({ id: platformTokens.id });
    if (!row) {
      throw new AppError("not_found", defineMessage("platform token not found"));
    }
    await recordUserEvent(tx, session.userId, "platform_token.revoked", now, { tokenId: id });
  });
  return { status: true as const };
}
