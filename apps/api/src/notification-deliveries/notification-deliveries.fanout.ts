import { notificationPreferences } from "@marquekey/db/notifications";
import type { NoticeEntry } from "@marquekey/platform/entries";
import { and, eq, inArray } from "drizzle-orm";
import { enqueueChatMessages } from "../chat-integrations/chat-integrations.service.ts";
import type { Deps, Tx } from "../infra/context.ts";
import { resellerMatches } from "../infra/scope.ts";
import { readSettings } from "../infra/settings.ts";
import type { Member } from "../notifications/notifications.audience.ts";
import { noticeEntry } from "../notifications/notifications.catalog.ts";
import { addInAppNotifications, claimNextEvent, recordFanoutFailure } from "../notifications/notifications.service.ts";
import {
  activeMembers,
  activeResellerMembers,
  resolveAudience,
  vendorSeesReseller,
} from "./notification-deliveries.audience.ts";
import { queueEmailDeliveries } from "./notification-deliveries.email.ts";

async function recordFailure(deps: Pick<Deps, "db" | "now" | "log">, eventId: string, error: unknown) {
  const settings = await readSettings(deps.db, ["notifications.fanoutMaxAttempts"]);
  const max = settings["notifications.fanoutMaxAttempts"];
  const attempts = await recordFanoutFailure(deps.db, eventId, max, deps.now());
  if (attempts >= max) {
    deps.log("notifications.fanout.abandoned", { eventId, attempts, error: String(error) });
  }
}

const NO_CHANNELS = { inApp: false, email: false };

type ClaimedEvent = NonNullable<Awaited<ReturnType<typeof claimNextEvent>>>;

interface Side {
  resellerId: string | null;
  members: Member[];
}

async function sidesOf(tx: Tx, event: ClaimedEvent): Promise<Side[]> {
  const vendor = async () => ({ resellerId: null, members: await activeMembers(tx, event.vendorId) });
  if (event.resellerId === null) {
    return [await vendor()];
  }
  const reseller = {
    resellerId: event.resellerId,
    members: await activeResellerMembers(tx, event.vendorId, event.resellerId),
  };
  return (await vendorSeesReseller(tx, event.vendorId, event.resellerId)) ? [reseller, await vendor()] : [reseller];
}

async function notifySide(tx: Tx, event: ClaimedEvent, entry: NoticeEntry, side: Side, now: Date) {
  const audience = resolveAudience(entry, side.members);
  if (audience.eligible.length === 0) {
    return;
  }
  const { resellerId } = side;
  const saved = await tx
    .select()
    .from(notificationPreferences)
    .where(
      and(
        eq(notificationPreferences.vendorId, event.vendorId),
        eq(notificationPreferences.eventType, event.type),
        resellerMatches(notificationPreferences.resellerId, { resellerId }),
        inArray(notificationPreferences.userId, audience.eligible),
      ),
    );
  const recipients = audience.eligible.map((userId) => {
    const preference = saved.find((row) => row.userId === userId);
    const channels = preference ?? (audience.byDefault.includes(userId) ? entry.defaults : NO_CHANNELS);
    return { userId, inApp: channels.inApp, email: channels.email || entry.mandatory };
  });
  await addInAppNotifications(
    tx,
    event,
    { resellerId, userIds: recipients.filter((recipient) => recipient.inApp).map((recipient) => recipient.userId) },
    now,
  );
  await queueEmailDeliveries(
    tx,
    event,
    { resellerId, userIds: recipients.filter((recipient) => recipient.email).map((recipient) => recipient.userId) },
    now,
  );
}

export async function fanOutPendingEvents(deps: Pick<Deps, "db" | "now" | "log">) {
  const skipped = new Set<string>();
  for (;;) {
    let claimedId: string | null = null;
    const isDone = await deps.db
      .transaction(async (tx) => {
        const now = deps.now();
        const event = await claimNextEvent(tx, now, skipped);
        if (!event) {
          return true;
        }
        claimedId = event.id;
        const entry = noticeEntry(event.type);
        if (!entry?.dataSchema.safeParse(event.data).success) {
          deps.log("notifications.fanout.invalid", { eventId: event.id, type: event.type });
          return false;
        }
        if (event.resellerId === null) {
          await enqueueChatMessages(tx, {
            vendorId: event.vendorId,
            mode: event.mode,
            eventId: event.id,
            eventType: event.type,
            now,
          });
        }
        for (const side of await sidesOf(tx, event)) {
          await notifySide(tx, event, entry, side, now);
        }
        return false;
      })
      .catch((error: unknown) => {
        if (!claimedId) {
          throw error;
        }
        skipped.add(claimedId);
        return recordFailure(deps, claimedId, error).then(() => false);
      });
    if (isDone) {
      return;
    }
  }
}
