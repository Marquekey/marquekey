import type { Tx } from "@marquekey/db";
import { users, verifications } from "@marquekey/db/users";
import { defineMessage, isLocaleAvailable } from "@marquekey/i18n";
import { newId } from "@marquekey/platform/ids";
import { generateSecret, hashSecret } from "@marquekey/platform/secrets";
import { addHours } from "@marquekey/platform/time";
import { hashPassword, verifyPassword } from "better-auth/crypto";
import { eq, sql } from "drizzle-orm";
import { z } from "zod";
import { recordEvent } from "../audit/audit.service.ts";
import { rateLimitAddress } from "../infra/client-ip.ts";
import type { BaseDeps, Deps } from "../infra/context.ts";
import { AppError, notFound } from "../infra/errors.ts";
import { enqueueEmail } from "../infra/mailer.ts";
import { OutboundError } from "../infra/outbound-http.ts";
import { enforceRateLimit } from "../infra/rate-limit.ts";
import { readSettings } from "../infra/settings.ts";
import { readInstanceSecret } from "../instance-secrets/instance-secrets.service.ts";
import { assertSignInAccountOpen, countFailedSignIn, throttleSignInIp } from "../sessions/sessions.service.ts";
import {
  credentialReplacedAt,
  dashboardLink,
  deleteUnverifiedUsersBefore,
  insertUnverifiedUser,
  insertVerifiedUserWithoutPassword,
  markEmailVerified,
  parseEmailAddress,
  passwordHashOf,
  replaceUnverifiedCredential,
  takeOverUnverifiedAccount,
} from "../users/users.service.ts";
import { createCloudVendor } from "../vendors/vendors.service.ts";

export const TURNSTILE_SECRET = "signup.turnstileSecret";
export const TURNSTILE_VERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";

const VERIFICATION_PREFIX = "mk_vfy_";
const VERIFICATION_IDENTIFIER = "cloud-signup:";
const SECONDS_PER_HOUR = 3_600;
const SECONDS_PER_DAY = 86_400;

const PendingSignupSchema = z.object({ userId: z.string(), vendorName: z.string() });
const TurnstileAnswerSchema = z.object({ success: z.boolean() });

type PendingSignup = z.infer<typeof PendingSignupSchema>;

function pendingOf(value: string | undefined): PendingSignup | null {
  if (value === undefined) {
    return null;
  }
  try {
    const parsed = PendingSignupSchema.safeParse(JSON.parse(value));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export interface SignupInput {
  email: string;
  password: string;
  name: string;
  vendorName: string;
  locale?: string | undefined;
  turnstileToken: string;
}

const SIGNUP_KEYS = [
  "instance.profile",
  "signup.enabled",
  "signup.turnstileSiteKey",
  "signup.rateLimits",
  "signup.blockedEmailDomains",
  "signup.unverifiedExpireHours",
  "auth.passwordMinLength",
] as const;

type SignupSettings = Awaited<ReturnType<typeof readSettings<(typeof SIGNUP_KEYS)[number]>>>;

const unavailable = () =>
  new AppError("signup_unavailable", defineMessage("sign-up is not available on this instance right now"));

const captchaFailed = () =>
  new AppError("captcha_failed", defineMessage("complete the check that you are a person and try again"));

const invalidLink = () =>
  new AppError("invalid_token", defineMessage("this verification link is not valid or expired"));

async function openSignup(deps: BaseDeps): Promise<SignupSettings> {
  const settings = await readSettings(deps.db, SIGNUP_KEYS);
  if (settings["instance.profile"] !== "cloud" || !settings["signup.enabled"]) {
    throw notFound("route");
  }
  return settings;
}

async function turnstileSecretOf(deps: Deps, settings: SignupSettings): Promise<string> {
  const secret = settings["signup.turnstileSiteKey"] ? await readInstanceSecret(deps.db, deps, TURNSTILE_SECRET) : null;
  if (!secret) {
    throw unavailable();
  }
  return secret;
}

export async function getSignupOptions(deps: Deps) {
  const settings = await openSignup(deps);
  const secret = settings["signup.turnstileSiteKey"] ? await readInstanceSecret(deps.db, deps, TURNSTILE_SECRET) : null;
  return {
    isAvailable: secret !== null,
    turnstileSiteKey: secret ? settings["signup.turnstileSiteKey"] : null,
    credentialRules: { minLength: settings["auth.passwordMinLength"] },
  };
}

async function assertHuman(deps: Deps, secret: string, token: string, ip: string) {
  const response = await deps.outbound
    .fetch(TURNSTILE_VERIFY_URL, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ secret, response: token, remoteip: ip }),
    })
    .catch((error: unknown) => {
      if (error instanceof OutboundError) {
        throw unavailable();
      }
      throw error;
    });
  if (!response.ok) {
    throw unavailable();
  }
  const answer = TurnstileAnswerSchema.safeParse(await response.json().catch(() => null));
  if (!answer.success) {
    throw unavailable();
  }
  if (!answer.data.success) {
    throw captchaFailed();
  }
}

async function signInTurnstileOf(deps: Deps): Promise<{ siteKey: string; secret: string } | null> {
  const settings = await readSettings(deps.db, ["instance.profile", "signup.turnstileSiteKey"]);
  const siteKey = settings["signup.turnstileSiteKey"];
  if (settings["instance.profile"] !== "cloud" || !siteKey) {
    return null;
  }
  const secret = await readInstanceSecret(deps.db, deps, TURNSTILE_SECRET);
  return secret ? { siteKey, secret } : null;
}

export async function signInTurnstileSiteKey(deps: Deps): Promise<string | null> {
  return (await signInTurnstileOf(deps))?.siteKey ?? null;
}

export async function assertHumanSignIn(deps: Deps, token: unknown, ip: string): Promise<void> {
  const turnstile = await signInTurnstileOf(deps);
  if (!turnstile) {
    return;
  }
  if (typeof token !== "string" || token === "") {
    throw captchaFailed();
  }
  await assertHuman(deps, turnstile.secret, token, ip);
}

function isBlockedDomain(email: string, blocked: readonly string[]): boolean {
  const domain = email.slice(email.lastIndexOf("@") + 1);
  return blocked.some((zone) => {
    const normalized = zone.toLowerCase().replace(/\.$/, "");
    return domain === normalized || domain.endsWith(`.${normalized}`);
  });
}

async function admit(
  deps: Deps,
  settings: SignupSettings,
  input: { email: string; turnstileToken: string; secret: string },
  ip: string,
  flow: string,
) {
  const email = parseEmailAddress(input.email);
  if (!email) {
    throw new AppError(
      "invalid_request",
      defineMessage("email: enter a valid email address"),
      {},
      { setting: "email" },
    );
  }
  const limits = settings["signup.rateLimits"];
  await enforceRateLimit(
    deps.db,
    `${flow}:ip:${rateLimitAddress(ip)}`,
    { max: limits.perIpPerHour, seconds: SECONDS_PER_HOUR },
    deps.now(),
  );
  await assertHuman(deps, input.secret, input.turnstileToken, ip);
  await enforceRateLimit(
    deps.db,
    `${flow}:domain:${email.slice(email.lastIndexOf("@") + 1)}`,
    { max: limits.perEmailDomainPerDay, seconds: SECONDS_PER_DAY },
    deps.now(),
  );
  if (isBlockedDomain(email, settings["signup.blockedEmailDomains"])) {
    throw new AppError(
      "invalid_request",
      defineMessage("email: use the email of your company or a personal one"),
      {},
      { setting: "email" },
    );
  }
  return email;
}

async function queueVerification(
  tx: Tx,
  deps: Deps,
  input: {
    userId: string;
    email: string;
    locale: string | null;
    vendorName: string;
    expireHours: number;
    isReplaced?: boolean;
  },
) {
  const now = deps.now();
  const token = generateSecret(VERIFICATION_PREFIX);
  const pending: PendingSignup = { userId: input.userId, vendorName: input.vendorName };
  await tx.update(users).set({ updatedAt: now }).where(eq(users.id, input.userId));
  await tx.delete(verifications).where(pendingUserIs(input.userId));
  await tx.insert(verifications).values({
    id: newId("vrf_", now),
    identifier: `${VERIFICATION_IDENTIFIER}${hashSecret(token)}`,
    value: JSON.stringify(pending),
    expiresAt: addHours(now, input.expireHours),
    createdAt: now,
    updatedAt: now,
  });
  await enqueueEmail(tx, deps, {
    to: input.email,
    locale: input.locale,
    vendor: null,
    subject: defineMessage("Verify your email"),
    lines: [
      defineMessage("Confirm that this email belongs to you to finish creating your account."),
      ...(input.isReplaced
        ? [
            defineMessage(
              "Someone signed up again with this email, so the password you enter now is the one of that last sign-up. If it was not you, sign up again with your own password before you verify.",
            ),
          ]
        : []),
      defineMessage("The link expires in {hours} hours. If you did not sign up, ignore this email."),
    ],
    values: { hours: input.expireHours },
    action: {
      label: defineMessage("Verify email"),
      url: dashboardLink(deps.config.MARQUEKEY_PUBLIC_URL, "/verify-email", { token }),
      isSecret: true,
    },
  });
}

function pendingUserIs(userId: string) {
  return sql`case when ${verifications.identifier} like ${`${VERIFICATION_IDENTIFIER}%`} then (${verifications.value})::jsonb ->> 'userId' end = ${userId}`;
}

async function pendingVendorNameOf(tx: Tx, userId: string, fallback: string): Promise<string> {
  const [row] = await tx
    .select({ value: verifications.value })
    .from(verifications)
    .where(pendingUserIs(userId))
    .limit(1);
  return pendingOf(row?.value)?.vendorName ?? fallback;
}

async function warnExistingAccount(tx: Tx, deps: Deps, user: { email: string; locale: string | null }) {
  await enqueueEmail(tx, deps, {
    to: user.email,
    locale: user.locale,
    vendor: null,
    subject: defineMessage("You already have an account"),
    lines: [
      defineMessage("Someone tried to create an account with this email, but it already has one."),
      defineMessage("If it was you, sign in instead. If you forgot your password, reset it from the sign-in page."),
    ],
    action: { label: defineMessage("Sign in"), url: dashboardLink(deps.config.MARQUEKEY_PUBLIC_URL, "/login", {}) },
  });
}

export async function signUp(deps: Deps, input: SignupInput, ip: string) {
  const settings = await openSignup(deps);
  const secret = await turnstileSecretOf(deps, settings);
  if (input.locale !== undefined && !isLocaleAvailable(input.locale)) {
    throw new AppError(
      "invalid_request",
      defineMessage("locale: this release does not include {locale}"),
      {
        locale: input.locale,
      },
      { setting: "locale" },
    );
  }
  const minLength = settings["auth.passwordMinLength"];
  if (input.password.length < minLength) {
    throw new AppError(
      "invalid_request",
      defineMessage("password: use at least {minLength} characters"),
      {
        minLength,
      },
      { setting: "password" },
    );
  }
  const email = await admit(deps, settings, { ...input, secret }, ip, "signup");
  const passwordHash = await hashPassword(input.password);
  const expireHours = settings["signup.unverifiedExpireHours"];
  await deps.db.transaction(async (tx) => {
    const userId = await insertUnverifiedUser(tx, {
      email,
      name: input.name,
      passwordHash,
      locale: input.locale ?? null,
      at: deps.now(),
    });
    if (userId) {
      await queueVerification(tx, deps, {
        userId,
        email,
        locale: input.locale ?? null,
        vendorName: input.vendorName,
        expireHours,
      });
      return;
    }
    const [existing] = await tx
      .select({ id: users.id, locale: users.locale, name: users.name, isVerified: users.emailVerified })
      .from(users)
      .where(eq(users.email, email));
    if (!existing) {
      return;
    }
    if (existing.isVerified) {
      await warnExistingAccount(tx, deps, { email, locale: existing.locale });
      return;
    }
    await replaceUnverifiedCredential(tx, existing.id, {
      name: input.name,
      passwordHash,
      locale: input.locale ?? null,
      at: deps.now(),
    });
    await queueVerification(tx, deps, {
      userId: existing.id,
      email,
      locale: input.locale ?? null,
      vendorName: input.vendorName,
      expireHours,
      isReplaced: true,
    });
  });
  return { email };
}

export async function resendVerification(deps: Deps, input: { email: string; turnstileToken: string }, ip: string) {
  const settings = await openSignup(deps);
  const secret = await turnstileSecretOf(deps, settings);
  const email = await admit(deps, settings, { ...input, secret }, ip, "signup-resend");
  await deps.db.transaction(async (tx) => {
    const [user] = await tx
      .select({ id: users.id, locale: users.locale, name: users.name, isVerified: users.emailVerified })
      .from(users)
      .where(eq(users.email, email))
      .for("update");
    if (!user || user.isVerified) {
      return;
    }
    await queueVerification(tx, deps, {
      userId: user.id,
      email,
      locale: user.locale,
      vendorName: await pendingVendorNameOf(tx, user.id, user.name),
      expireHours: settings["signup.unverifiedExpireHours"],
    });
  });
  return { email };
}

export async function verifySignup(deps: Deps, input: { token: string; password: string }, ip: string) {
  const settings = await openSignup(deps);
  const identifier = `${VERIFICATION_IDENTIFIER}${input.token.startsWith(VERIFICATION_PREFIX) ? hashSecret(input.token) : ""}`;
  const [row] = await deps.db.select().from(verifications).where(eq(verifications.identifier, identifier));
  const pending = pendingOf(row?.value);
  if (!row || row.expiresAt <= deps.now() || !pending) {
    throw invalidLink();
  }
  const [user] = await deps.db.select().from(users).where(eq(users.id, pending.userId));
  if (!user) {
    throw invalidLink();
  }
  await throttleSignInIp(deps, ip);
  await assertSignInAccountOpen(deps, user.email);
  const hash = await passwordHashOf(deps.db, user.id);
  const isValid = hash ? await verifyPassword({ hash, password: input.password }) : false;
  if (!isValid) {
    const replacedAt = await credentialReplacedAt(deps.db, user.id);
    const since = addHours(deps.now(), -settings["signup.unverifiedExpireHours"]);
    if (replacedAt === null || replacedAt <= since) {
      await countFailedSignIn(deps, user.email);
    }
    throw new AppError("invalid_password", defineMessage("enter the password you chose when you signed up"));
  }
  return deps.db.transaction(async (tx) => {
    const [consumed] = await tx
      .delete(verifications)
      .where(eq(verifications.id, row.id))
      .returning({ id: verifications.id });
    const [locked] = await tx.select().from(users).where(eq(users.id, user.id)).for("update");
    if (!consumed || !locked || locked.emailVerified) {
      throw invalidLink();
    }
    await markEmailVerified(tx, locked.id, deps.now());
    const { vendor, productId } = await createCloudVendor(deps, tx, {
      userId: locked.id,
      vendorName: pending.vendorName,
    });
    return {
      email: locked.email,
      vendor: { id: vendor.id, name: vendor.name, slug: vendor.slug },
      productId,
    };
  });
}

export type SocialSignupOutcome = "ready" | "closed";

export async function signUpWithSocialProfile(
  deps: Deps,
  input: { provider: "github" | "google"; email: string; name: string; vendorName: string | null },
): Promise<SocialSignupOutcome> {
  const [known] = await deps.db
    .select({ isVerified: users.emailVerified })
    .from(users)
    .where(eq(users.email, input.email));
  if (known?.isVerified) {
    return "ready";
  }
  const settings = await readSettings(deps.db, SIGNUP_KEYS);
  if (settings["instance.profile"] !== "cloud" || !settings["signup.enabled"]) {
    return "closed";
  }
  if (!known) {
    if (isBlockedDomain(input.email, settings["signup.blockedEmailDomains"])) {
      return "closed";
    }
    await enforceRateLimit(
      deps.db,
      `signup-social:domain:${input.email.slice(input.email.lastIndexOf("@") + 1)}`,
      { max: settings["signup.rateLimits"].perEmailDomainPerDay, seconds: SECONDS_PER_DAY },
      deps.now(),
    );
  }
  await deps.db.transaction(async (tx) => {
    const now = deps.now();
    const [locked] = await tx.select().from(users).where(eq(users.email, input.email)).for("update");
    if (locked?.emailVerified) {
      return;
    }
    let userId: string | null = locked?.id ?? null;
    let vendorName = input.vendorName ?? input.name;
    if (locked) {
      vendorName = input.vendorName ?? (await pendingVendorNameOf(tx, locked.id, input.name));
      await tx.delete(verifications).where(pendingUserIs(locked.id));
      await takeOverUnverifiedAccount(tx, locked.id, { name: input.name, at: now });
    } else {
      userId = await insertVerifiedUserWithoutPassword(tx, {
        email: input.email,
        name: input.name,
        locale: null,
        at: now,
      });
    }
    if (!userId) {
      return;
    }
    const { vendor, productId } = await createCloudVendor(deps, tx, { userId, vendorName, via: input.provider });
    if (locked) {
      await recordEvent(
        tx,
        { type: "system" },
        {
          action: "user.credentials_cleared",
          vendorId: vendor.id,
          at: now,
          data: { reason: "social_sign_in", provider: input.provider, userId, productId },
        },
      );
    }
  });
  return "ready";
}

export async function purgeUnverifiedAccounts(deps: BaseDeps) {
  const hours = (await readSettings(deps.db, ["signup.unverifiedExpireHours"]))["signup.unverifiedExpireHours"];
  return { users: await deleteUnverifiedUsersBefore(deps.db, addHours(deps.now(), -hours)) };
}
