import type { LiveOrTest } from "@marquekey/contracts/primitives";
import { resellerMembers } from "@marquekey/db/enterprise/resellers";
import { memberships } from "@marquekey/db/members";
import { notificationDeliveries, notificationEvents } from "@marquekey/db/notifications";
import { resellers } from "@marquekey/db/resellers";
import { users } from "@marquekey/db/users";
import { type ApiMessage, defineMessage, type Locale, resolveLocale } from "@marquekey/i18n";
import { NOTICE_SEVERITIES, type NoticeSeverity } from "@marquekey/platform/entries";
import { newId } from "@marquekey/platform/ids";
import type { Role } from "@marquekey/platform/roles";
import { addSeconds, daysBefore, SECONDS } from "@marquekey/platform/time";
import { and, asc, eq, inArray, lt, lte, max, sql } from "drizzle-orm";
import type { Deps, Tx } from "../infra/context.ts";
import { translate } from "../infra/i18n.ts";
import { type EmailContent, enqueueEmail } from "../infra/mailer.ts";
import { readSettings, vendorSetting } from "../infra/settings.ts";
import { eligibilityOf } from "../notifications/notifications.audience.ts";
import { noticeEntry } from "../notifications/notifications.catalog.ts";
import { modeOf, renderEvent } from "../notifications/notifications.service.ts";
import { dashboardLink } from "../users/users.service.ts";
import { resellerNoticeRole } from "./notification-deliveries.audience.ts";

const SETTINGS_LINE = defineMessage("Change your notification settings: {url}");
const CRITICAL_PREFIX = defineMessage("Critical: ");
const TEST_PREFIX = defineMessage("[Test] ");
const TEST_LINE = defineMessage("This notification comes from test mode.");
const MANDATORY_REASON = defineMessage("You get this because it cannot be turned off for your role.");
const SETTINGS_REASON = defineMessage("You get this because of your notification settings.");
const DIGEST_SUBJECT = defineMessage("{count} notifications: {titles}");
const MORE_NOTIFICATIONS = defineMessage("{count, plural, one {# more notification.} other {# more notifications.}}");
const OPEN = defineMessage("Open");
const OPEN_NOTIFICATIONS = defineMessage("Open notifications");

function nextDigestTime(now: Date, hour: number): Date {
  const today = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), hour));
  return today > now ? today : addSeconds(today, SECONDS.day);
}

function earliestSend(
  now: Date,
  options: { isDaily: boolean; hasGroup: boolean; digestHour: number; groupWaitSeconds: number },
): Date {
  if (options.isDaily) {
    return nextDigestTime(now, options.digestHour);
  }
  return options.hasGroup ? addSeconds(now, options.groupWaitSeconds) : now;
}

export async function queueEmailDeliveries(
  tx: Tx,
  event: typeof notificationEvents.$inferSelect,
  recipients: { resellerId: string | null; userIds: readonly string[] },
  now: Date,
) {
  const { resellerId, userIds } = recipients;
  if (userIds.length === 0) {
    return;
  }
  const settings = await readSettings(tx, [
    "notifications.emailWindowSeconds",
    "notifications.emailGroupWaitSeconds",
    "notifications.dailyDigestHourUtc",
  ]);
  const lastSent = new Map(
    (
      await tx
        .select({ userId: notificationDeliveries.userId, sentAt: max(notificationDeliveries.sentAt) })
        .from(notificationDeliveries)
        .where(and(inArray(notificationDeliveries.userId, [...userIds]), eq(notificationDeliveries.status, "sent")))
        .groupBy(notificationDeliveries.userId)
    ).map((row) => [row.userId, row.sentAt]),
  );
  const isUrgent = event.severity === "critical" || noticeEntry(event.type)?.mandatory === true;
  const isDaily = !isUrgent && noticeEntry(event.type)?.isDaily === true;
  const earliest = earliestSend(now, {
    isDaily,
    hasGroup: event.groupKey !== null,
    digestHour: settings["notifications.dailyDigestHourUtc"],
    groupWaitSeconds: settings["notifications.emailGroupWaitSeconds"],
  });
  const rows = userIds.map((userId) => {
    const sentAt = lastSent.get(userId) ?? null;
    const windowEnd = sentAt ? addSeconds(sentAt, settings["notifications.emailWindowSeconds"]) : null;
    return {
      id: newId("ndl_", now),
      vendorId: event.vendorId,
      notificationEventId: event.id,
      userId,
      resellerId,
      status: "pending" as const,
      sendAfter: windowEnd && windowEnd > earliest && !isUrgent ? windowEnd : earliest,
      createdAt: now,
    };
  });
  await tx
    .insert(notificationDeliveries)
    .values(rows)
    .onConflictDoNothing({ target: [notificationDeliveries.notificationEventId, notificationDeliveries.userId] });
}

interface Rendered {
  severity: NoticeSeverity;
  isMandatory: boolean;
  title: string;
  text: string;
  path: string | null;
  fields: { label: string; value: string }[];
}

interface EmailContext {
  locale: Locale;
  to: string;
  maxPerEmail: number;
  publicUrl: string;
  vendor: { id: string; mode: LiveOrTest };
  resellerId: string | null;
  isTest: boolean;
}

function composeEmail(items: Rendered[], context: EmailContext): EmailContent | null {
  const [first] = items;
  if (!first) {
    return null;
  }
  const { locale, publicUrl, vendor } = context;
  const _ = (message: ApiMessage, values?: Record<string, unknown>) => translate(locale, message, values);
  const settingsLine = _(SETTINGS_LINE, { url: dashboardLink(publicUrl, "/notifications/preferences", {}) });
  const prefix = (severity: NoticeSeverity) =>
    `${context.isTest ? _(TEST_PREFIX) : ""}${severity === "critical" ? _(CRITICAL_PREFIX) : ""}`;
  const footer = [
    ...(context.isTest ? [_(TEST_LINE)] : []),
    _(first.isMandatory ? MANDATORY_REASON : SETTINGS_REASON),
    settingsLine,
  ];
  const base = { to: context.to, locale, vendor, resellerId: context.resellerId };
  if (items.length === 1) {
    return {
      ...base,
      subject: `${prefix(first.severity)}${first.title}`,
      lines: [first.text, ...first.fields.map((field) => `${field.label}: ${field.value}`), ...footer],
      action: first.path
        ? { label: OPEN, url: dashboardLink(publicUrl, first.path, {}) }
        : { label: OPEN_NOTIFICATIONS, url: dashboardLink(publicUrl, "/notifications", {}) },
    };
  }
  const shown = items.slice(0, context.maxPerEmail);
  const hidden = items.length - shown.length;
  const titles = shown
    .slice(0, 3)
    .map((item) => item.title)
    .join(", ");
  return {
    ...base,
    subject: `${prefix(first.severity)}${_(DIGEST_SUBJECT, { count: items.length, titles })}`,
    lines: [
      ...shown.map((item) => `${prefix(item.severity)}${item.title}. ${item.text}`),
      ...(hidden > 0 ? [_(MORE_NOTIFICATIONS, { count: hidden })] : []),
      ...footer,
    ],
    action: { label: OPEN_NOTIFICATIONS, url: dashboardLink(publicUrl, "/notifications", {}) },
  };
}

type DueRow = {
  delivery: typeof notificationDeliveries.$inferSelect;
  event: typeof notificationEvents.$inferSelect;
  vendorAccess: string | null;
};

function groupBySender(rows: DueRow[]): DueRow[][] {
  const groups = new Map<string, DueRow[]>();
  for (const row of rows) {
    const key = `${row.event.vendorId}|${row.event.mode ?? ""}|${row.delivery.resellerId ?? ""}`;
    groups.set(key, [...(groups.get(key) ?? []), row]);
  }
  return [...groups.values()];
}

async function sendGroup(
  tx: Tx,
  deps: Pick<Deps, "secrets" | "config" | "now">,
  group: DueRow[],
  context: {
    user: typeof users.$inferSelect;
    settings: { "notifications.emailMaxPerDigest": number };
    limits: { title: number; text: number };
  },
) {
  const [head] = group;
  if (!head) {
    return;
  }
  const { user, settings, limits } = context;
  const vendorId = head.event.vendorId;
  const eventMode = modeOf(head.event.mode);
  const locale =
    resolveLocale(user.locale) ?? resolveLocale(await vendorSetting(tx, vendorId, "locales.default")) ?? "en";
  const email: EmailContext = {
    locale,
    to: user.email,
    maxPerEmail: settings["notifications.emailMaxPerDigest"],
    publicUrl: deps.config.MARQUEKEY_PUBLIC_URL,
    vendor: { id: vendorId, mode: eventMode ?? "live" },
    resellerId: head.delivery.resellerId,
    isTest: eventMode !== null && eventMode !== "live",
  };
  const rendered = group.map(({ event }) => ({
    severity: event.severity,
    isMandatory: noticeEntry(event.type)?.mandatory === true,
    ...renderEvent(limits, event, locale),
  }));
  const send = async (items: Rendered[]) => {
    const content = composeEmail(items, email);
    if (content) {
      await enqueueEmail(tx, deps, content);
    }
  };
  for (const item of rendered.filter((candidate) => candidate.isMandatory)) {
    await send([item]);
  }
  await send(
    rendered
      .filter((item) => !item.isMandatory)
      .sort((a, b) => NOTICE_SEVERITIES.indexOf(b.severity) - NOTICE_SEVERITIES.indexOf(a.severity)),
  );
}

export async function sendDueDeliveries(deps: Pick<Deps, "db" | "now" | "secrets" | "config">) {
  const now = deps.now();
  const people = await deps.db
    .selectDistinct({ userId: notificationDeliveries.userId })
    .from(notificationDeliveries)
    .where(and(eq(notificationDeliveries.status, "pending"), lte(notificationDeliveries.sendAfter, now)));
  const settings = await readSettings(deps.db, [
    "notifications.emailMaxPerDigest",
    "notifications.titleMaxCharacters",
    "notifications.textMaxCharacters",
  ]);
  const limits = {
    title: settings["notifications.titleMaxCharacters"],
    text: settings["notifications.textMaxCharacters"],
  };
  for (const { userId } of people) {
    await deps.db.transaction(async (tx) => {
      const due = await tx
        .select({
          delivery: notificationDeliveries,
          event: notificationEvents,
          vendorAccess: sql<
            string | null
          >`(select ${resellers.vendorAccess} from ${resellers} where ${resellers.vendorId} = ${notificationEvents.vendorId} and ${resellers.id} = ${notificationEvents.resellerId})`,
        })
        .from(notificationDeliveries)
        .innerJoin(
          notificationEvents,
          and(
            eq(notificationEvents.vendorId, notificationDeliveries.vendorId),
            eq(notificationEvents.id, notificationDeliveries.notificationEventId),
          ),
        )
        .where(
          and(
            eq(notificationDeliveries.userId, userId),
            eq(notificationDeliveries.status, "pending"),
            lte(notificationDeliveries.sendAfter, now),
          ),
        )
        .orderBy(asc(notificationEvents.occurredAt), asc(notificationEvents.id))
        .for("update", { of: notificationDeliveries, skipLocked: true });
      if (due.length === 0) {
        return;
      }
      const [user] = await tx.select().from(users).where(eq(users.id, userId));
      const roles = new Map<string, Role>(
        (
          await tx
            .select({ vendorId: memberships.vendorId, role: memberships.role })
            .from(memberships)
            .where(eq(memberships.userId, userId))
        ).map((row) => [row.vendorId, row.role]),
      );
      const resellerRoles = new Map<string, Role>(
        (
          await tx
            .select({ resellerId: resellerMembers.resellerId, role: resellerMembers.role })
            .from(resellerMembers)
            .where(eq(resellerMembers.userId, userId))
        ).map((row) => [row.resellerId, resellerNoticeRole(row.role)]),
      );
      const canReceive = user && !user.deactivatedAt && user.emailVerified;
      const isEligible = ({ delivery, event, vendorAccess }: DueRow) => {
        const entry = noticeEntry(event.type);
        const role = delivery.resellerId ? resellerRoles.get(delivery.resellerId) : roles.get(event.vendorId);
        const isVisible = delivery.resellerId !== null || event.resellerId === null || vendorAccess === "full";
        return (
          canReceive &&
          isVisible &&
          entry !== null &&
          role !== undefined &&
          eligibilityOf(entry, { role, isInstanceOperator: user.isInstanceOperator }).isEligible
        );
      };
      const sendable = due.filter(isEligible);
      const skipped = due.filter((row) => !sendable.includes(row));
      if (skipped.length > 0) {
        await tx
          .update(notificationDeliveries)
          .set({ status: "skipped", skipReason: "recipient_not_eligible" })
          .where(
            inArray(
              notificationDeliveries.id,
              skipped.map((row) => row.delivery.id),
            ),
          );
      }
      if (!user || sendable.length === 0) {
        return;
      }
      for (const group of groupBySender(sendable)) {
        await sendGroup(tx, deps, group, { user, settings, limits });
      }
      await tx
        .update(notificationDeliveries)
        .set({ status: "sent", sentAt: now })
        .where(
          inArray(
            notificationDeliveries.id,
            sendable.map((row) => row.delivery.id),
          ),
        );
    });
  }
}

export async function cleanupEmailDeliveries(deps: Pick<Deps, "db" | "now">) {
  const settings = await readSettings(deps.db, ["notifications.deliveryRetentionDays"]);
  const cutoff = daysBefore(deps.now(), settings["notifications.deliveryRetentionDays"]);
  await deps.db.delete(notificationDeliveries).where(lt(notificationDeliveries.createdAt, cutoff));
}
