import type { Tx } from "@marquekey/db";
import { users } from "@marquekey/db/users";
import { isNotDeletedVendor, vendors } from "@marquekey/db/vendors";
import { defineMessage, isLocaleAvailable } from "@marquekey/i18n";
import { newId } from "@marquekey/platform/ids";
import { generateSecret, hashSecret } from "@marquekey/platform/secrets";
import { addHours } from "@marquekey/platform/time";
import { eq, sql } from "drizzle-orm";
import { recordEvent } from "../audit/audit.service.ts";
import { assignVendorPlan, INTERNAL_PLAN_KEY, planIdOfKey } from "../cloud-plans/cloud-plans.service.ts";
import { rateLimitAddress } from "../infra/client-ip.ts";
import type { BaseDeps } from "../infra/context.ts";
import { AppError } from "../infra/errors.ts";
import { enforceRateLimit, perMinute } from "../infra/rate-limit.ts";
import { instanceSetting } from "../infra/settings.ts";
import { insertMembership } from "../members/members.service.ts";
import { consumeVerification, saveVerification } from "../sessions/sessions.service.ts";
import { dashboardLink, insertUserWithPassword, normalizeEmail } from "../users/users.service.ts";
import { insertVendorWithFreeSlug, vendorSlugOf } from "../vendors/vendors.service.ts";

const SETUP_LOCK = 801_106;
const SETUP_LINK_IDENTIFIER = "setup-link";
const SETUP_PREFIX = "mk_setup_";
const INVALID_LINK = defineMessage("the setup link is not valid or expired; generate a new one on the server");

async function hasOperator(db: BaseDeps["db"]) {
  const [operator] = await db.select({ id: users.id }).from(users).where(eq(users.isInstanceOperator, true)).limit(1);
  return Boolean(operator);
}

export async function getSetupStatus(deps: BaseDeps) {
  return { isRequired: !(await hasOperator(deps.db)) };
}

export async function issueSetupLink(deps: BaseDeps) {
  if (await hasOperator(deps.db)) {
    throw new AppError("setup_completed", defineMessage("the instance already has its owner"));
  }
  const now = deps.now();
  const ttlHours = await instanceSetting(deps.db, "setup.linkTtlHours");
  const token = generateSecret(SETUP_PREFIX);
  const expiresAt = addHours(now, ttlHours);
  await deps.db.transaction((tx) =>
    saveVerification(tx, { identifier: SETUP_LINK_IDENTIFIER, value: hashSecret(token), expiresAt, at: now }),
  );
  return { url: dashboardLink(deps.config.MARQUEKEY_PUBLIC_URL, "/setup", { token }), expiresAt };
}

async function insertOperatorVendor(deps: BaseDeps, tx: Tx, name: string, now: Date) {
  const planId = await planIdOfKey(tx, INTERNAL_PLAN_KEY);
  if (!planId) {
    throw new AppError(
      "internal_error",
      defineMessage("the cloud plans are not seeded; run marquekey-admin seed-cloud"),
    );
  }
  const vendor = await insertVendorWithFreeSlug(deps, tx, { name, at: now });
  await assignVendorPlan(tx, { vendorId: vendor.id, planId, assignedBy: "system", at: now });
  return vendor;
}

async function insertVendor(
  deps: BaseDeps,
  tx: Tx,
  input: { vendorName: string | undefined; isCloud: boolean },
  now: Date,
): Promise<typeof vendors.$inferSelect> {
  const name = input.vendorName?.trim();
  if (!name) {
    throw new AppError(
      "invalid_request",
      defineMessage("vendorName: enter the name of your company"),
      {},
      { setting: "vendorName" },
    );
  }
  if (input.isCloud) {
    return insertOperatorVendor(deps, tx, name, now);
  }
  const [vendor] = await tx
    .insert(vendors)
    .values({ id: newId("ven_", now), name, slug: vendorSlugOf(name), createdAt: now })
    .returning();
  return vendor as typeof vendors.$inferSelect;
}

export async function completeSetup(
  deps: BaseDeps,
  input: { token: string; email: string; name: string; password: string; vendorName?: string; locale?: string },
  ip: string,
) {
  const limit = await perMinute(deps.db, "setup.perIpPerMinute");
  await enforceRateLimit(deps.db, `setup:ip:${rateLimitAddress(ip)}`, limit, deps.now());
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
  const minLength = await instanceSetting(deps.db, "auth.passwordMinLength");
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
  const email = normalizeEmail(input.email);
  const now = deps.now();
  return deps.db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(${SETUP_LOCK})`);
    const [operator] = await tx.select({ id: users.id }).from(users).where(eq(users.isInstanceOperator, true)).limit(1);
    if (operator) {
      throw new AppError("setup_completed", defineMessage("the instance already has its owner"));
    }
    const link = await consumeVerification(tx, {
      identifier: SETUP_LINK_IDENTIFIER,
      value: input.token.startsWith(SETUP_PREFIX) ? hashSecret(input.token) : "",
      at: now,
    });
    if (link === null) {
      throw new AppError("invalid_setup_link", INVALID_LINK);
    }
    const isCloud = (await instanceSetting(tx, "instance.profile")) === "cloud";
    const existing = isCloud ? [] : await tx.select().from(vendors).where(isNotDeletedVendor).limit(2);
    if (existing.length > 1) {
      throw new AppError("internal_error", defineMessage("a self-hosted instance has a single vendor"));
    }
    const vendor = existing[0] ?? (await insertVendor(deps, tx, { vendorName: input.vendorName, isCloud }, now));
    const [taken] = await tx.select({ id: users.id }).from(users).where(eq(users.email, email));
    if (taken) {
      throw new AppError(
        "user_exists",
        defineMessage("a user with {email} already exists"),
        { email },
        { setting: "email" },
      );
    }
    const userId = await insertUserWithPassword(tx, {
      email,
      name: input.name.trim(),
      password: input.password,
      isInstanceOperator: true,
      locale: input.locale ?? null,
      at: now,
    });
    await insertMembership(tx, { id: newId("mem_", now), vendorId: vendor.id, userId, role: "owner", createdAt: now });
    await recordEvent(
      tx,
      { type: "user", id: userId },
      { action: "instance.setup_completed", vendorId: vendor.id, at: now, data: { userId } },
    );
    return {
      user: { id: userId, email, name: input.name.trim() },
      vendor: { id: vendor.id, name: vendor.name, slug: vendor.slug },
    };
  });
}
