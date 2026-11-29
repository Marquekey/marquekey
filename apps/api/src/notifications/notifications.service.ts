import type { LiveOrTest } from "@marquekey/contracts/primitives";
import type { Db } from "@marquekey/db";
import { notificationEvents, notifications } from "@marquekey/db/notifications";
import { defineMessage, type Locale } from "@marquekey/i18n";
import type { NoticeGroup, NoticeSeverity } from "@marquekey/platform/entries";
import { newId } from "@marquekey/platform/ids";
import { testOrLive } from "@marquekey/platform/modes";
import { NOTICES } from "@marquekey/platform/notices";
import { daysBefore } from "@marquekey/platform/time";
import { and, asc, count, eq, inArray, isNull, lt, notInArray, sql } from "drizzle-orm";
import type { Deps, Principal, Tx } from "../infra/context.ts";
import { AppError } from "../infra/errors.ts";
import { translate } from "../infra/i18n.ts";
import { afterPosition, type Keyset, orderOf, pageWindow, toPage } from "../infra/pagination.ts";

import { resellerVisible } from "../infra/scope.ts";
import { readSettings } from "../infra/settings.ts";
import { type DataOf, NOTICE_TYPES, type NoticeType, noticeEntry } from "./notifications.catalog.ts";

const NOTIFICATIONS_ORDER: Keyset = { sort: notifications.createdAt, id: notifications.id, direction: "desc" };

const NOT_FOUND = defineMessage("notification not found");

export interface NoticeEventInput<T extends NoticeType> {
  type: T;
  vendorId: string;
  resellerId: string | null;
  mode?: LiveOrTest | null;
  subject: { type: string; ref: string; name: string };
  severity?: NoticeSeverity;
  groupKey?: string | null;
  data: DataOf<T>;
  dedupeKey: string;
  at: Date;
}

export function modeOf(mode: string | null): LiveOrTest | null {
  return mode === null ? null : testOrLive(mode);
}

function severityOf(type: string, requested: NoticeSeverity | undefined): NoticeSeverity {
  const entry = noticeEntry(type);
  if (!entry) {
    throw new Error(`unknown notification type ${type}`);
  }
  if (typeof entry.severity === "string") {
    return entry.severity;
  }
  if (!requested || !entry.severity.includes(requested)) {
    throw new Error(`${type}: send a severity among ${entry.severity.join(", ")}`);
  }
  return requested;
}

export async function emitNotice<T extends NoticeType>(tx: Tx, event: NoticeEventInput<T>): Promise<string | null> {
  const entry = noticeEntry(event.type);
  if (!entry) {
    throw new Error(`unknown notification type ${event.type}`);
  }
  if (event.resellerId !== null && !entry.reseller) {
    throw new Error(`${event.type} is not a notice of a reseller`);
  }
  const data = entry.dataSchema.parse(event.data) as Record<string, unknown>;
  const [inserted] = await tx
    .insert(notificationEvents)
    .values({
      id: newId("nev_", event.at),
      vendorId: event.vendorId,
      resellerId: event.resellerId,
      mode: event.mode ?? null,
      type: event.type,
      severity: severityOf(event.type, event.severity),
      subjectType: event.subject.type,
      subjectRef: event.subject.ref,
      subjectName: event.subject.name,
      groupKey: event.groupKey ?? null,
      dedupeKey: `${event.mode ?? "any"}:${event.dedupeKey}`,
      data,
      occurredAt: event.at,
    })
    .onConflictDoNothing({ target: [notificationEvents.vendorId, notificationEvents.dedupeKey] })
    .returning({ id: notificationEvents.id });
  return inserted?.id ?? null;
}

type StoredEvent = typeof notificationEvents.$inferSelect;

export async function claimNextEvent(tx: Tx, at: Date, excluded: ReadonlySet<string>) {
  const [event] = await tx
    .select()
    .from(notificationEvents)
    .where(
      and(
        isNull(notificationEvents.fannedOutAt),
        excluded.size > 0 ? notInArray(notificationEvents.id, [...excluded]) : undefined,
      ),
    )
    .orderBy(asc(notificationEvents.occurredAt), asc(notificationEvents.id))
    .limit(1)
    .for("update", { skipLocked: true });
  if (!event) {
    return null;
  }
  await tx.update(notificationEvents).set({ fannedOutAt: at }).where(eq(notificationEvents.id, event.id));
  return event;
}

export async function addInAppNotifications(
  tx: Tx,
  event: Pick<StoredEvent, "id" | "vendorId">,
  recipients: { resellerId: string | null; userIds: readonly string[] },
  at: Date,
) {
  if (recipients.userIds.length === 0) {
    return;
  }
  await tx
    .insert(notifications)
    .values(
      recipients.userIds.map((userId) => ({
        id: newId("ntf_", at),
        vendorId: event.vendorId,
        userId,
        resellerId: recipients.resellerId,
        notificationEventId: event.id,
        createdAt: at,
      })),
    )
    .onConflictDoNothing({ target: [notifications.userId, notifications.notificationEventId] });
}

export function renderEvent(
  limits: { title: number; text: number },
  event: Pick<StoredEvent, "type" | "severity" | "data" | "subjectType" | "subjectRef" | "subjectName" | "mode">,
  locale: Locale,
) {
  const entry = noticeEntry(event.type);
  const parsed = entry?.dataSchema.safeParse(event.data);
  if (!entry || !parsed?.success) {
    return { title: event.subjectName, text: "", path: null, fields: [] };
  }
  const rendered = entry.render(
    {
      data: parsed.data,
      severity: event.severity,
      subject: { type: event.subjectType, ref: event.subjectRef, name: event.subjectName },
      mode: modeOf(event.mode),
      locale,
    },
    (message, values) => translate(locale, message, values),
  );
  return { ...rendered, title: rendered.title.slice(0, limits.title), text: rendered.text.slice(0, limits.text) };
}

function groupOf(type: NoticeType): NoticeGroup {
  return NOTICES[type].group;
}

type InboxOwner = Pick<Principal, "vendorId" | "userId" | "resellerId">;

function ownedBy(principal: InboxOwner) {
  return and(
    eq(notifications.vendorId, principal.vendorId),
    eq(notifications.userId, principal.userId),
    resellerVisible(notificationEvents.resellerId, principal),
  );
}

function eventOfNotification() {
  return and(
    eq(notificationEvents.vendorId, notifications.vendorId),
    eq(notificationEvents.id, notifications.notificationEventId),
  );
}

export interface InboxFilters {
  unread?: boolean;
  severity?: NoticeSeverity;
  group?: NoticeGroup;
  cursor?: string | undefined;
  limit?: number | undefined;
}

export async function listNotifications(
  deps: Pick<Deps, "db" | "now">,
  principal: Principal,
  locale: Locale,
  filters: InboxFilters,
) {
  const settings = await readSettings(deps.db, [
    "notifications.pageSize",
    "notifications.recentDays",
    "notifications.titleMaxCharacters",
    "notifications.textMaxCharacters",
  ]);
  const window = await pageWindow(
    deps.db,
    { cursor: filters.cursor, limit: filters.limit ?? settings["notifications.pageSize"] },
    "ntf_",
  );
  const limits = {
    title: settings["notifications.titleMaxCharacters"],
    text: settings["notifications.textMaxCharacters"],
  };
  const groupTypes = filters.group ? NOTICE_TYPES.filter((type) => groupOf(type) === filters.group) : null;
  const rows = await deps.db
    .select({ notification: notifications, event: notificationEvents })
    .from(notifications)
    .innerJoin(notificationEvents, eventOfNotification())
    .where(
      and(
        ownedBy(principal),
        filters.unread ? isNull(notifications.readAt) : undefined,
        filters.severity ? eq(notificationEvents.severity, filters.severity) : undefined,
        groupTypes ? inArray(notificationEvents.type, groupTypes) : undefined,
        afterPosition(window, NOTIFICATIONS_ORDER),
      ),
    )
    .orderBy(...orderOf(NOTIFICATIONS_ORDER))
    .limit(window.limit + 1);
  return toPage(
    rows,
    window,
    ({ notification }) => ({ key: notification.createdAt, id: notification.id }),
    ({ notification, event }) => ({
      id: notification.id,
      type: event.type,
      group: noticeEntry(event.type)?.group ?? "instance",
      severity: event.severity,
      mode: modeOf(event.mode),
      ...renderEvent(limits, event, locale),
      subject: { type: event.subjectType, ref: event.subjectRef },
      occurredAt: event.occurredAt.toISOString(),
      isRecent: event.occurredAt > daysBefore(deps.now(), settings["notifications.recentDays"]),
      readAt: notification.readAt?.toISOString() ?? null,
    }),
  );
}

export async function countUnreadNotifications(deps: Pick<Deps, "db">, principal: Principal) {
  const [row] = await deps.db
    .select({ count: count() })
    .from(notifications)
    .innerJoin(notificationEvents, eventOfNotification())
    .where(and(ownedBy(principal), isNull(notifications.readAt)));
  return { count: row?.count ?? 0 };
}

export async function markNotificationRead(deps: Pick<Deps, "db" | "now">, principal: Principal, id: string) {
  const [found] = await deps.db
    .select({ id: notifications.id, readAt: notifications.readAt })
    .from(notifications)
    .innerJoin(notificationEvents, eventOfNotification())
    .where(and(ownedBy(principal), eq(notifications.id, id)));
  if (!found) {
    throw new AppError("not_found", NOT_FOUND);
  }
  if (!found.readAt) {
    await deps.db.update(notifications).set({ readAt: deps.now() }).where(eq(notifications.id, found.id));
  }
  return { status: true as const };
}

export async function markAllNotificationsRead(deps: Pick<Deps, "db" | "now">, principal: Principal) {
  await deps.db
    .update(notifications)
    .set({ readAt: deps.now() })
    .where(
      and(
        eq(notifications.vendorId, principal.vendorId),
        eq(notifications.userId, principal.userId),
        isNull(notifications.readAt),
        inArray(
          notifications.notificationEventId,
          deps.db
            .select({ id: notificationEvents.id })
            .from(notificationEvents)
            .where(
              and(
                eq(notificationEvents.vendorId, principal.vendorId),
                resellerVisible(notificationEvents.resellerId, principal),
              ),
            ),
        ),
      ),
    );
  return { status: true as const };
}

export async function recordFanoutFailure(db: Db | Tx, eventId: string, maxAttempts: number, at: Date) {
  const [updated] = await db
    .update(notificationEvents)
    .set({
      fanoutAttempts: sql`${notificationEvents.fanoutAttempts} + 1`,
      fannedOutAt: sql`case when ${notificationEvents.fanoutAttempts} + 1 >= ${maxAttempts} then ${at.toISOString()}::timestamptz else null end`,
    })
    .where(eq(notificationEvents.id, eventId))
    .returning({ attempts: notificationEvents.fanoutAttempts });
  return updated?.attempts ?? 0;
}

export async function cleanupNotificationHistory(deps: Pick<Deps, "db" | "now">) {
  const settings = await readSettings(deps.db, ["notifications.inboxRetentionDays", "notifications.maxPerPerson"]);
  const cutoff = daysBefore(deps.now(), settings["notifications.inboxRetentionDays"]);
  const maxPerPerson = settings["notifications.maxPerPerson"];
  await deps.db.delete(notifications).where(lt(notifications.createdAt, cutoff));
  await deps.db.execute(sql`delete from ${notifications} where ${notifications.id} in (
    select id from (select id, row_number() over (partition by user_id, vendor_id order by id desc) as position
      from ${notifications}) ranked where ranked.position > ${maxPerPerson})`);
  await deps.db
    .delete(notificationEvents)
    .where(
      and(
        lt(notificationEvents.occurredAt, cutoff),
        sql`not exists (select 1 from ${notifications} where ${notifications.notificationEventId} = ${notificationEvents.id})`,
      ),
    );
}
