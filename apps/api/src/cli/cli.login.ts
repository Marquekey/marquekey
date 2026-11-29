import { randomBytes, randomInt } from "node:crypto";
import { CLI_USER_CODE_LENGTH, CLI_USER_CODE_LETTERS, cliLogins } from "@marquekey/db/cli";
import { sessions } from "@marquekey/db/sessions";
import { defineMessage } from "@marquekey/i18n";
import { newId } from "@marquekey/platform/ids";
import { generateSecret, hashSecret } from "@marquekey/platform/secrets";
import { addDays, addHours, addSeconds } from "@marquekey/platform/time";
import { and, eq, gt, lte } from "drizzle-orm";
import { recordEvent } from "../audit/audit.service.ts";
import { bearerTokenOf, rateLimitAddress, truncatedIp } from "../infra/client-ip.ts";
import type { BaseDeps, Principal, Session, Tx } from "../infra/context.ts";
import { AppError } from "../infra/errors.ts";
import { enforceRateLimit, perMinute } from "../infra/rate-limit.ts";
import { instanceSetting } from "../infra/settings.ts";
import { assertReauthenticated } from "../sessions/sessions.service.ts";
import type { ClientReport } from "./cli.schemas.ts";

const POLL_SECONDS = 5;
const SLOW_DOWN_SECONDS = POLL_SECONDS + 2;
const CODE_ATTEMPTS = 5;
const LOGIN_SECRET = /^mk_cld_[A-Za-z0-9_-]{32,128}$/;
const VERIFICATION_PATH = "/dashboard/cli-login";
const REAUTH_PATH = "/dashboard/cli-reauth";

type CliLogin = typeof cliLogins.$inferSelect;

function newUserCode(): string {
  return Array.from(
    { length: CLI_USER_CODE_LENGTH },
    () => CLI_USER_CODE_LETTERS[randomInt(CLI_USER_CODE_LETTERS.length)],
  ).join("");
}

function shown(code: string): string {
  const half = CLI_USER_CODE_LENGTH / 2;
  return `${code.slice(0, half)}-${code.slice(half)}`;
}

function normalizedCode(input: string): string {
  return input.toUpperCase().replace(/[^A-Z]/g, "");
}

function expired() {
  return new AppError("cli_login_expired", defineMessage("this sign-in expired; start it again from the terminal"));
}

function notFound() {
  return new AppError("not_found", defineMessage("no sign-in waits for this code; check it and try again"));
}

export function cliLoginSecretOf(headers: Headers): string {
  const secret = bearerTokenOf(headers);
  if (!LOGIN_SECRET.test(secret)) {
    throw new AppError(
      "unauthenticated",
      defineMessage("send the sign-in secret of the CLI as Authorization: Bearer mk_cld_..."),
    );
  }
  return secret;
}

export async function startCliLogin(deps: BaseDeps, secret: string, report: ClientReport, ip: string) {
  const now = deps.now();
  const limit = await perMinute(deps.db, "cli.loginStartsPerIpPerMinute");
  await enforceRateLimit(deps.db, `cli-login:start:${rateLimitAddress(ip)}`, limit, now);
  const secretHash = hashSecret(secret);
  const [reused] = await deps.db
    .select({ id: cliLogins.id })
    .from(cliLogins)
    .where(eq(cliLogins.secretHash, secretHash));
  if (reused) {
    throw new AppError("invalid_request", defineMessage("start each sign-in with a new secret"));
  }
  const expiresAt = addSeconds(now, await instanceSetting(deps.db, "cli.loginTtlSeconds"));
  for (let attempt = 0; attempt < CODE_ATTEMPTS; attempt++) {
    const userCode = newUserCode();
    const [created] = await deps.db
      .insert(cliLogins)
      .values({
        id: newId("clg_", now),
        secretHash,
        userCode,
        ...report,
        ipTruncated: truncatedIp(ip),
        status: "pending",
        expiresAt,
        createdAt: now,
      })
      .onConflictDoNothing()
      .returning({ id: cliLogins.id });
    if (created) {
      return {
        userCode: shown(userCode),
        verificationUrl: `${deps.config.MARQUEKEY_PUBLIC_URL}${VERIFICATION_PATH}`,
        requestedMode: report.requestedMode,
        expiresAt: expiresAt.toISOString(),
        intervalSeconds: POLL_SECONDS,
      };
    }
  }
  throw new AppError("internal_error", defineMessage("this sign-in could not get a free code; try again"));
}

async function sessionExpiry(tx: Tx, login: CliLogin, approvedAt: Date) {
  if (login.requestedMode === "live") {
    return addHours(approvedAt, await instanceSetting(tx, "cli.liveSessionMaxAgeHours"));
  }
  return addDays(approvedAt, await instanceSetting(tx, "cli.sessionMaxAgeDays"));
}

async function issueCliSession(tx: Tx, deps: BaseDeps, login: CliLogin, ip: string) {
  const now = deps.now();
  const [approving] = await tx
    .select()
    .from(sessions)
    .where(and(eq(sessions.id, login.approvedSessionId ?? ""), eq(sessions.kind, "web"), gt(sessions.expiresAt, now)));
  if (!approving || !login.vendorId || !login.approvedBy || !login.approvedAt) {
    throw expired();
  }
  const token = generateSecret("mk_cs_");
  const expiresAt = await sessionExpiry(tx, login, login.approvedAt);
  const id = newId("ses_", now);
  await tx.insert(sessions).values({
    id,
    token: randomBytes(32).toString("base64url"),
    kind: "cli",
    cliTokenHash: hashSecret(token),
    modeMax: login.requestedMode,
    vendorId: login.vendorId,
    userId: login.approvedBy,
    expiresAt,
    ipAddress: ip,
    userAgent: `${login.clientName}/${login.clientVersion} (${login.os}/${login.arch}; ${login.hostname})`,
    authMethod: approving.authMethod,
    ssoConnectionId: approving.ssoConnectionId,
    idpMfa: approving.idpMfa,
    secondFactorAt: approving.secondFactorAt,
    authenticatedAt: login.approvedAt,
    lastActiveAt: now,
    createdAt: now,
    updatedAt: now,
  });
  return { token, session: { id, modeMax: login.requestedMode, expiresAt: expiresAt.toISOString() } };
}

export async function redeemCliLogin(deps: BaseDeps, secret: string, ip: string) {
  const secretHash = hashSecret(secret);
  return deps.db.transaction(async (tx) => {
    const [login] = await tx.select().from(cliLogins).where(eq(cliLogins.secretHash, secretHash)).for("update");
    const now = deps.now();
    if (!login || login.status === "redeemed" || login.expiresAt <= now) {
      throw expired();
    }
    if (login.status === "denied") {
      throw new AppError("cli_login_denied", defineMessage("this sign-in was denied in the dashboard"));
    }
    if (login.status === "pending") {
      if (login.lastPolledAt && addSeconds(login.lastPolledAt, POLL_SECONDS - 1) > now) {
        throw new AppError(
          "slow_down",
          defineMessage("ask less often; wait {seconds} seconds between checks"),
          { seconds: SLOW_DOWN_SECONDS },
          { retryAfter: SLOW_DOWN_SECONDS },
        );
      }
      await tx.update(cliLogins).set({ lastPolledAt: now }).where(eq(cliLogins.id, login.id));
      return { status: "pending" as const };
    }
    const issued = await issueCliSession(tx, deps, login, ip);
    await tx.update(cliLogins).set({ status: "redeemed", lastPolledAt: now }).where(eq(cliLogins.id, login.id));
    return { status: "approved" as const, ...issued };
  });
}

async function throttleCodeAttempts(deps: BaseDeps, session: Session) {
  const limit = await perMinute(deps.db, "cli.loginCodeAttemptsPerMinute");
  await enforceRateLimit(deps.db, `cli-login:code:${session.userId}`, limit, deps.now());
}

async function pendingLogin(tx: Tx, deps: BaseDeps, userCode: string) {
  const [login] = await tx
    .select()
    .from(cliLogins)
    .where(
      and(
        eq(cliLogins.kind, "login"),
        eq(cliLogins.userCode, normalizedCode(userCode)),
        eq(cliLogins.status, "pending"),
        gt(cliLogins.expiresAt, deps.now()),
      ),
    )
    .for("update");
  if (!login) {
    throw notFound();
  }
  return login;
}

function panelSessionOf(principal: Principal): Session {
  const { session } = principal;
  if (session?.kind !== "web") {
    throw new AppError("panel_session_required", defineMessage("approve the sign-in of the CLI in the dashboard"));
  }
  return session;
}

function loginView(login: CliLogin, ip: string) {
  return {
    id: login.id,
    clientName: login.clientName,
    clientVersion: login.clientVersion,
    hostname: login.hostname,
    os: login.os,
    arch: login.arch,
    approximateIp: login.ipTruncated,
    isOtherIp: login.ipTruncated !== truncatedIp(ip),
    requestedMode: login.requestedMode,
    requestedAt: login.createdAt.toISOString(),
    expiresAt: login.expiresAt.toISOString(),
  };
}

export async function lookUpCliLogin(deps: BaseDeps, principal: Principal, userCode: string, ip: string) {
  await throttleCodeAttempts(deps, panelSessionOf(principal));
  return deps.db.transaction(async (tx) => {
    const login = await pendingLogin(tx, deps, userCode);
    return loginView(login, ip);
  });
}

export async function approveCliLogin(deps: BaseDeps, principal: Principal, userCode: string) {
  const session = panelSessionOf(principal);
  await throttleCodeAttempts(deps, session);
  await assertReauthenticated(deps, session);
  return deps.db.transaction(async (tx) => {
    const login = await pendingLogin(tx, deps, userCode);
    if (principal.resellerId !== null && login.requestedMode === "live" && principal.mode !== "live") {
      throw new AppError(
        "forbidden",
        defineMessage("your reseller works in test mode; sign in to the CLI for test mode"),
      );
    }
    const at = deps.now();
    await tx
      .update(cliLogins)
      .set({
        status: "approved",
        vendorId: principal.vendorId,
        approvedBy: session.userId,
        approvedSessionId: session.id,
        approvedAt: at,
      })
      .where(eq(cliLogins.id, login.id));
    await recordEvent(
      tx,
      { type: "user", id: session.userId },
      {
        action: "cli.login_approved",
        vendorId: principal.vendorId,
        resellerId: principal.resellerId,
        at,
        data: {
          loginId: login.id,
          clientName: login.clientName,
          hostname: login.hostname,
          modeMax: login.requestedMode,
        },
      },
    );
    return { status: true as const };
  });
}

export async function denyCliLogin(deps: BaseDeps, principal: Principal, userCode: string) {
  await throttleCodeAttempts(deps, panelSessionOf(principal));
  return deps.db.transaction(async (tx) => {
    const login = await pendingLogin(tx, deps, userCode);
    await tx.update(cliLogins).set({ status: "denied" }).where(eq(cliLogins.id, login.id));
    await recordDenial(tx, deps, principal, login, principal.vendorId);
    return { status: true as const };
  });
}

async function recordDenial(tx: Tx, deps: BaseDeps, principal: Principal, login: CliLogin, vendorId: string) {
  await recordEvent(
    tx,
    { type: "user", id: principal.userId },
    {
      action: "cli.login_denied",
      vendorId,
      resellerId: principal.resellerId,
      at: deps.now(),
      data: { loginId: login.id, kind: login.kind, clientName: login.clientName, hostname: login.hostname },
    },
  );
}

const USER_AGENT = /^([^/]+)\/(\S+) \(([^/]+)\/([^;]+); ([^)]+)\)$/;

export async function requestCliReauth(deps: BaseDeps, session: Session, ip: string) {
  if (session.kind !== "cli" || !session.vendorId) {
    throw new AppError(
      "invalid_request",
      defineMessage("this reauthenticates a CLI session; the dashboard has its own"),
    );
  }
  const now = deps.now();
  const limit = await perMinute(deps.db, "cli.reauthStartsPerPersonPerMinute");
  await enforceRateLimit(deps.db, `cli-reauth:start:${session.userId}`, limit, now);
  const [row] = await deps.db
    .select({ userAgent: sessions.userAgent })
    .from(sessions)
    .where(eq(sessions.id, session.id));
  const [
    ,
    clientName = "marquekey",
    clientVersion = "unknown",
    os = "unknown",
    arch = "unknown",
    hostname = "unknown",
  ] = USER_AGENT.exec(row?.userAgent ?? "") ?? [];
  const expiresAt = addSeconds(now, await instanceSetting(deps.db, "cli.loginTtlSeconds"));
  for (let attempt = 0; attempt < CODE_ATTEMPTS; attempt++) {
    const [created] = await deps.db
      .insert(cliLogins)
      .values({
        id: newId("clg_", now),
        kind: "reauth",
        cliSessionId: session.id,
        vendorId: session.vendorId,
        userCode: newUserCode(),
        clientName,
        clientVersion,
        hostname,
        os,
        arch,
        ipTruncated: truncatedIp(ip),
        requestedMode: session.modeMax ?? "test",
        status: "pending",
        expiresAt,
        createdAt: now,
      })
      .onConflictDoNothing()
      .returning({ id: cliLogins.id });
    if (created) {
      return {
        id: created.id,
        confirmationUrl: `${deps.config.MARQUEKEY_PUBLIC_URL}${REAUTH_PATH}/${created.id}`,
        expiresAt: expiresAt.toISOString(),
        intervalSeconds: POLL_SECONDS,
      };
    }
  }
  throw new AppError("internal_error", defineMessage("this confirmation could not get a free code; try again"));
}

async function ownReauth(tx: Tx, deps: BaseDeps, session: Session, id: string) {
  const [found] = await tx
    .select({ login: cliLogins, ownerId: sessions.userId })
    .from(cliLogins)
    .innerJoin(sessions, eq(sessions.id, cliLogins.cliSessionId))
    .where(and(eq(cliLogins.id, id), eq(cliLogins.kind, "reauth")))
    .for("update", { of: cliLogins });
  if (!found) {
    throw notFound();
  }
  if (found.ownerId !== session.userId) {
    throw new AppError("forbidden", defineMessage("only the person who started this confirmation can answer it"));
  }
  if (found.login.status !== "pending" || found.login.expiresAt <= deps.now()) {
    throw expired();
  }
  return found.login;
}

export async function getCliReauth(deps: BaseDeps, principal: Principal, id: string, ip: string) {
  const session = panelSessionOf(principal);
  return deps.db.transaction(async (tx) => loginView(await ownReauth(tx, deps, session, id), ip));
}

export async function confirmCliReauth(deps: BaseDeps, principal: Principal, id: string) {
  const session = panelSessionOf(principal);
  const method = await assertReauthenticated(deps, session);
  if (method !== "password" && method !== "passkey") {
    throw new AppError("reauth_required", defineMessage("confirm it is you with your password or a passkey"));
  }
  return deps.db.transaction(async (tx) => {
    const login = await ownReauth(tx, deps, session, id);
    if (login.vendorId !== principal.vendorId) {
      throw notFound();
    }
    const at = deps.now();
    await tx
      .update(sessions)
      .set({ reauthenticatedAt: at, reauthMethod: method })
      .where(eq(sessions.id, login.cliSessionId ?? ""));
    await tx
      .update(cliLogins)
      .set({ status: "approved", approvedBy: session.userId, approvedSessionId: session.id, approvedAt: at })
      .where(eq(cliLogins.id, login.id));
    await recordEvent(
      tx,
      { type: "user", id: session.userId },
      {
        action: "cli.session_reauthenticated",
        vendorId: login.vendorId ?? principal.vendorId,
        resellerId: principal.resellerId,
        at,
        data: { sessionId: login.cliSessionId ?? "", method },
      },
    );
    return { status: true as const };
  });
}

export async function denyCliReauth(deps: BaseDeps, principal: Principal, id: string) {
  const session = panelSessionOf(principal);
  return deps.db.transaction(async (tx) => {
    const login = await ownReauth(tx, deps, session, id);
    await tx.update(cliLogins).set({ status: "denied" }).where(eq(cliLogins.id, login.id));
    await recordDenial(tx, deps, principal, login, login.vendorId ?? principal.vendorId);
    return { status: true as const };
  });
}

export async function hasPendingReauth(deps: BaseDeps, sessionId: string) {
  const [pending] = await deps.db
    .select({ id: cliLogins.id })
    .from(cliLogins)
    .where(
      and(eq(cliLogins.cliSessionId, sessionId), eq(cliLogins.status, "pending"), gt(cliLogins.expiresAt, deps.now())),
    )
    .limit(1);
  return Boolean(pending);
}

export async function purgeCliLogins(deps: BaseDeps) {
  const removed = await deps.db
    .delete(cliLogins)
    .where(lte(cliLogins.expiresAt, deps.now()))
    .returning({ id: cliLogins.id });
  return removed.length;
}
