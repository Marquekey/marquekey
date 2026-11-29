import { notificationPreferences } from "@marquekey/db/notifications";
import { defineMessage, type Locale } from "@marquekey/i18n";
import { NOTICE_GROUP_NAMES, NOTICE_GROUPS } from "@marquekey/platform/entries";
import { NOTICES } from "@marquekey/platform/notices";
import { and, eq } from "drizzle-orm";
import { recordEvent } from "../audit/audit.service.ts";
import type { Deps, Principal } from "../infra/context.ts";
import { AppError } from "../infra/errors.ts";
import { translate } from "../infra/i18n.ts";
import { resellerMatches } from "../infra/scope.ts";
import { eligibilityOf, noticeRoleOf } from "../notifications/notifications.audience.ts";
import { NOTICE_TYPES, type NoticeType } from "../notifications/notifications.catalog.ts";

const KNOWN_TYPES = new Set<string>(NOTICE_TYPES);
const NO_CHANNELS = { inApp: false, email: false };
const UNKNOWN_TYPE = defineMessage("eventType: {eventType} is not a notification type");
const MANDATORY = defineMessage("The email of this notification cannot be turned off.");
const NOT_ELIGIBLE = defineMessage("You cannot receive this notification with your role.");

function memberOf(principal: Principal) {
  return {
    role: noticeRoleOf(principal),
    isInstanceOperator: principal.session?.user.isInstanceOperator ?? false,
    isReseller: principal.resellerId !== null,
  };
}

export async function listNoticeTypes(deps: Pick<Deps, "db">, principal: Principal, locale: Locale) {
  const saved = await deps.db
    .select()
    .from(notificationPreferences)
    .where(
      and(
        eq(notificationPreferences.userId, principal.userId),
        eq(notificationPreferences.vendorId, principal.vendorId),
        resellerMatches(notificationPreferences.resellerId, principal),
      ),
    );
  const member = memberOf(principal);
  const savedByType = new Map(saved.map((row) => [row.eventType, row]));
  const visible = NOTICE_TYPES.filter((type) => principal.resellerId === null || NOTICES[type].reseller);
  const items = visible.map((type) => {
    const entry = NOTICES[type];
    const { isEligible, isDefault } = eligibilityOf(entry, member);
    const preference = savedByType.get(type);
    const effective = isEligible ? (preference ?? (isDefault ? entry.defaults : NO_CHANNELS)) : NO_CHANNELS;
    return {
      type,
      group: entry.group,
      description: translate(locale, entry.description),
      severity: typeof entry.severity === "string" ? [entry.severity] : [...entry.severity],
      isEligible,
      isDefault,
      isMandatory: entry.mandatory && isEligible,
      defaults: entry.defaults,
      inApp: effective.inApp,
      email: entry.mandatory && isEligible ? true : effective.email,
    };
  });
  return {
    groups: NOTICE_GROUPS.filter((group) => items.some((item) => item.group === group)).map((group) => ({
      id: group,
      name: translate(locale, NOTICE_GROUP_NAMES[group]),
      types: items.filter((item) => item.group === group),
    })),
  };
}

function assertPreferenceAllowed(
  item: { eventType: string; inApp: boolean; email: boolean },
  member: ReturnType<typeof memberOf>,
) {
  if (!KNOWN_TYPES.has(item.eventType)) {
    throw new AppError("invalid_request", UNKNOWN_TYPE, { eventType: item.eventType });
  }
  const entry = NOTICES[item.eventType as NoticeType];
  const isEligible = eligibilityOf(entry, member).isEligible && (!member.isReseller || entry.reseller);
  if (!isEligible && (item.inApp || item.email)) {
    throw new AppError("notification_not_eligible", NOT_ELIGIBLE, {}, { eventType: item.eventType });
  }
  if (isEligible && entry.mandatory && !item.email) {
    throw new AppError("mandatory_notification", MANDATORY, {}, { eventType: item.eventType });
  }
}

export async function updateNoticePreferences(
  deps: Pick<Deps, "db" | "now">,
  principal: Principal,
  items: readonly { eventType: string; inApp: boolean; email: boolean }[],
  locale: Locale,
) {
  const member = memberOf(principal);
  const now = deps.now();
  for (const item of items) {
    assertPreferenceAllowed(item, member);
  }
  for (const item of items) {
    await deps.db
      .insert(notificationPreferences)
      .values({
        userId: principal.userId,
        vendorId: principal.vendorId,
        resellerId: principal.resellerId,
        eventType: item.eventType,
        inApp: item.inApp,
        email: item.email,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: [
          notificationPreferences.userId,
          notificationPreferences.vendorId,
          notificationPreferences.resellerScope,
          notificationPreferences.eventType,
        ],
        set: { inApp: item.inApp, email: item.email, updatedAt: now },
      });
  }
  await recordEvent(
    deps.db as Parameters<typeof recordEvent>[0],
    { type: "user", id: principal.userId },
    {
      action: "notification_preferences.updated",
      vendorId: principal.vendorId,
      resellerId: principal.resellerId,
      at: now,
      data: { eventTypes: items.map((item) => item.eventType) },
    },
  );
  return listNoticeTypes(deps, principal, locale);
}
