import { timingSafeEqual } from "node:crypto";
import { createOTP } from "@better-auth/utils/otp";
import { memberships } from "@marquekey/db/members";
import { twoFactors } from "@marquekey/db/two-factors";
import { users } from "@marquekey/db/users";
import { isNotDeletedVendor, vendors } from "@marquekey/db/vendors";
import { defineMessage } from "@marquekey/i18n";
import { hashSecret } from "@marquekey/platform/secrets";
import { totpStep } from "@marquekey/platform/time";
import { symmetricDecrypt } from "better-auth/crypto";
import { and, eq, isNull, lt, or } from "drizzle-orm";
import { recordUserEvent } from "../audit/audit.service.ts";
import { rateLimitAddress } from "../infra/client-ip.ts";
import type { BaseDeps, Deps, Session } from "../infra/context.ts";
import { AppError } from "../infra/errors.ts";
import { assertNotLocked, enforceRateLimit, perMinute } from "../infra/rate-limit.ts";
import { readSettings } from "../infra/settings.ts";
import { emitNotice } from "../notifications/notifications.service.ts";
import { hasPasskey, removePasskeys } from "../passkeys/passkeys.service.ts";
import type { PasskeyAssertion } from "../sessions/sessions.schemas.ts";
import {
  clearSecondFactorOfSessions,
  countFailedAttempt,
  markSecondFactor,
  revokeUserSessions,
  verifySessionPasskey,
} from "../sessions/sessions.service.ts";
import { normalizeEmail, setTwoFactorEnabled } from "../users/users.service.ts";

const TOTP_CODE = /^\d{6}$/;
const SHA256_HEX = /^[0-9a-f]{64}$/;
export const RECOVERY_CODES_AAD = "two_factors.backup_codes";

export function hashRecoveryCode(code: string): string {
  return hashSecret(code);
}

function hashedCodes(json: string): string {
  const codes: string[] = JSON.parse(json);
  return JSON.stringify(codes.map((code) => (SHA256_HEX.test(code) ? code : hashRecoveryCode(code))));
}

export function recoveryCodeStorage(deps: Pick<Deps, "db" | "secrets">) {
  return {
    encrypt: async (json: string) => deps.secrets.seal(deps.db, "instance", hashedCodes(json), RECOVERY_CODES_AAD),
    decrypt: async (stored: string) =>
      hashedCodes(await deps.secrets.open(deps.db, "instance", stored, RECOVERY_CODES_AAD)),
  };
}

async function throttleSecondFactor(deps: BaseDeps, userId: string | null, ip: string) {
  const ipLimit = await perMinute(deps.db, "auth.secondFactorPerIpPerMinute");
  await enforceRateLimit(deps.db, `two-factor:ip:${rateLimitAddress(ip)}`, ipLimit, deps.now());
  if (!userId) {
    return;
  }
  const settings = await readSettings(deps.db, [
    "auth.secondFactorPerAccountPerWindow",
    "auth.secondFactorWindowMinutes",
  ]);
  const accountLimit = {
    max: settings["auth.secondFactorPerAccountPerWindow"],
    seconds: settings["auth.secondFactorWindowMinutes"] * 60,
  };
  await enforceRateLimit(deps.db, `two-factor:account:${userId}`, accountLimit, deps.now());
  await assertNotLocked(deps.db, `two-factor:lock:${userId}`, deps.now());
}

async function countFailedSecondFactor(deps: BaseDeps, userId: string) {
  await countFailedAttempt(deps, `two-factor:lock:${userId}`, userId, "second_factor");
}

async function verifyTotpCode(
  deps: BaseDeps,
  input: { userId: string; ip: string; code: string; isEnabling: boolean },
) {
  await throttleSecondFactor(deps, input.userId, input.ip);
  const [row] = await deps.db
    .select({ verified: twoFactors.verified })
    .from(twoFactors)
    .where(eq(twoFactors.userId, input.userId));
  if (!row) {
    throw new AppError("invalid_request", defineMessage("two-factor authentication is not set up"));
  }
  if (row.verified === input.isEnabling) {
    throw new AppError(
      "invalid_request",
      input.isEnabling
        ? defineMessage("two-factor authentication is already on")
        : defineMessage("two-factor authentication is not on"),
    );
  }
  const isValid = await deps.db.transaction(async (tx) => {
    const [stored] = await tx
      .select({ secret: twoFactors.secret })
      .from(twoFactors)
      .where(eq(twoFactors.userId, input.userId));
    if (!stored || !TOTP_CODE.test(input.code)) {
      return false;
    }
    const secret = await symmetricDecrypt({ key: deps.config.MARQUEKEY_SESSION_SECRET, data: stored.secret });
    const otp = createOTP(secret);
    const currentStep = totpStep(deps.now());
    let matchedStep: number | null = null;
    for (const step of [currentStep - 1, currentStep, currentStep + 1]) {
      if (timingSafeEqual(Buffer.from(await otp.hotp(step)), Buffer.from(input.code))) {
        matchedStep = step;
      }
    }
    if (matchedStep === null) {
      return false;
    }
    const consumed = await tx
      .update(twoFactors)
      .set({ lastTotpStep: matchedStep })
      .where(
        and(
          eq(twoFactors.userId, input.userId),
          or(isNull(twoFactors.lastTotpStep), lt(twoFactors.lastTotpStep, matchedStep)),
        ),
      )
      .returning({ id: twoFactors.id });
    return consumed.length > 0;
  });
  if (!isValid) {
    await countFailedSecondFactor(deps, input.userId);
    throw new AppError("invalid_second_factor", defineMessage("the code is not valid"));
  }
}

async function consumeRecoveryCode(deps: Deps, input: { userId: string; ip: string; code: string }) {
  await throttleSecondFactor(deps, input.userId, input.ip);
  const isValid = await deps.db.transaction(async (tx) => {
    const storage = recoveryCodeStorage({ db: tx, secrets: deps.secrets });
    const [row] = await tx
      .select({ id: twoFactors.id, backupCodes: twoFactors.backupCodes })
      .from(twoFactors)
      .where(and(eq(twoFactors.userId, input.userId), eq(twoFactors.verified, true)))
      .for("update");
    if (!row) {
      return false;
    }
    const hashes: string[] = JSON.parse(await storage.decrypt(row.backupCodes));
    const hash = hashRecoveryCode(input.code);
    if (!hashes.includes(hash)) {
      return false;
    }
    const remaining = JSON.stringify(hashes.filter((stored) => stored !== hash));
    await tx
      .update(twoFactors)
      .set({ backupCodes: await storage.encrypt(remaining) })
      .where(eq(twoFactors.id, row.id));
    return true;
  });
  if (!isValid) {
    await countFailedSecondFactor(deps, input.userId);
    throw new AppError("invalid_second_factor", defineMessage("the code is not valid"));
  }
}

export async function checkSecondFactorVerification(
  deps: BaseDeps,
  input: {
    isRecoveryCode: boolean;
    body: Record<string, unknown>;
    session: { id: string; userId: string } | null;
    pending: { userId: string; hasFirstFactor: boolean } | null;
    ip: string;
  },
) {
  if (input.body.trustDevice === true || input.body.disableSession === true) {
    throw new AppError("invalid_request", defineMessage("trustDevice and disableSession are not supported"));
  }
  const code = typeof input.body.code === "string" ? input.body.code : "";
  if (input.session) {
    if (input.isRecoveryCode) {
      throw new AppError("invalid_request", defineMessage("recovery codes are only used to sign in"));
    }
    await verifyTotpCode(deps, { userId: input.session.userId, ip: input.ip, code, isEnabling: true });
    const { id, userId } = input.session;
    await deps.db.transaction(async (tx) => {
      const revoked = await revokeUserSessions(tx, userId, { sessionId: id });
      await recordUserEvent(tx, userId, "user.sessions_revoked", deps.now(), {
        scope: "others",
        count: revoked,
        reason: "second_factor_enabled",
      });
    });
    return;
  }
  if (!input.pending?.hasFirstFactor) {
    await throttleSecondFactor(deps, null, input.ip);
    throw new AppError("unauthenticated", defineMessage("this sign-in expired; sign in again"));
  }
  if (input.isRecoveryCode) {
    await throttleSecondFactor(deps, input.pending.userId, input.ip);
    return;
  }
  await verifyTotpCode(deps, { userId: input.pending.userId, ip: input.ip, code, isEnabling: false });
}

export async function recordSecondFactorVerification(
  deps: BaseDeps,
  input: { userId: string | null; errorCode: string | null; isEnabling: boolean },
) {
  if (!input.userId) {
    return;
  }
  if (input.errorCode === "INVALID_BACKUP_CODE") {
    await countFailedSecondFactor(deps, input.userId);
    return;
  }
  if (input.errorCode || !input.isEnabling) {
    return;
  }
  const userId = input.userId;
  await deps.db.transaction((tx) =>
    recordUserEvent(tx, userId, "user.second_factor_enabled", deps.now(), { method: "totp" }),
  );
}

export async function recordSecondFactorDisabled(deps: BaseDeps, userId: string) {
  const at = deps.now();
  await deps.db.transaction(async (tx) => {
    await recordUserEvent(tx, userId, "user.second_factor_disabled", at, { method: "totp" });
    const rows = await tx
      .select({ vendorId: memberships.vendorId, email: users.email })
      .from(memberships)
      .innerJoin(users, eq(users.id, memberships.userId))
      .innerJoin(vendors, eq(vendors.id, memberships.vendorId))
      .where(and(eq(memberships.userId, userId), isNotDeletedVendor));
    for (const row of rows) {
      await emitNotice(tx, {
        type: "user.second_factor_disabled",
        vendorId: row.vendorId,
        resellerId: null,
        mode: null,
        severity: "warning",
        subject: { type: "user", ref: userId, name: row.email },
        dedupeKey: `user.second_factor_disabled:${userId}:${at.toISOString()}`,
        data: { method: "totp" },
        at,
      });
    }
  });
}

export async function assertKeepsSecondFactor(deps: BaseDeps, userId: string) {
  await deps.db.transaction(async (tx) => {
    await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for("update");
    const passkey = await hasPasskey(tx, userId);
    if (!passkey) {
      throw new AppError(
        "second_factor_required",
        defineMessage("add a passkey before turning off the authenticator app; the dashboard needs a second factor"),
      );
    }
  });
}

export async function ensureSecondFactorRemains(deps: BaseDeps, userId: string) {
  await deps.db.transaction(async (tx) => {
    const [user] = await tx
      .select({ totp: users.twoFactorEnabled })
      .from(users)
      .where(eq(users.id, userId))
      .for("update");
    const passkey = await hasPasskey(tx, userId);
    if (!user?.totp && !passkey) {
      await clearSecondFactorOfSessions(tx, userId);
    }
  });
}

export async function stepUpSecondFactor(
  deps: Deps,
  session: Session,
  proof: { code?: string | undefined; passkey?: PasskeyAssertion | undefined },
  ip: string,
) {
  if (proof.passkey) {
    await throttleSecondFactor(deps, session.userId, ip);
    if (!(await verifySessionPasskey(deps, session, proof.passkey))) {
      await countFailedSecondFactor(deps, session.userId);
      throw new AppError("invalid_passkey", defineMessage("the passkey was not accepted"));
    }
  } else if (TOTP_CODE.test(proof.code ?? "")) {
    await verifyTotpCode(deps, { userId: session.userId, ip, code: proof.code ?? "", isEnabling: false });
  } else {
    await consumeRecoveryCode(deps, { userId: session.userId, ip, code: proof.code ?? "" });
  }
  const now = deps.now();
  await markSecondFactor(deps.db, session.id, now);
  return { secondFactorAt: now.toISOString() };
}

export async function resetSecondFactor(deps: BaseDeps, email: string) {
  const normalized = normalizeEmail(email);
  return deps.db.transaction(async (tx) => {
    const [user] = await tx
      .select({ id: users.id, email: users.email })
      .from(users)
      .where(eq(users.email, normalized))
      .for("update");
    if (!user) {
      throw new AppError("not_found", defineMessage("no user has the email {email}"), { email: normalized });
    }
    const removedTotp = await tx
      .delete(twoFactors)
      .where(eq(twoFactors.userId, user.id))
      .returning({ id: twoFactors.id });
    const removedPasskeys = await removePasskeys(tx, user.id);
    const sessionsRevoked = await revokeUserSessions(tx, user.id);
    await setTwoFactorEnabled(tx, user.id, false, deps.now());
    const result = {
      email: user.email,
      removedTotp: removedTotp.length > 0,
      removedPasskeys,
      sessionsRevoked,
    };
    await recordUserEvent(tx, user.id, "user.second_factor_reset", deps.now(), { via: "admin", ...result });
    return result;
  });
}
