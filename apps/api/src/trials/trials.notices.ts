import type { Tx } from "@marquekey/db";
import { licenses } from "@marquekey/db/licenses";
import { products } from "@marquekey/db/products";
import { storeCustomers } from "@marquekey/db/store-users";
import { trials } from "@marquekey/db/trials";
import { defineMessage } from "@marquekey/i18n";
import { daysUntil } from "@marquekey/platform/time";
import { and, asc, eq, gt, isNull, lte, or } from "drizzle-orm";
import { recordEvent } from "../audit/audit.service.ts";
import { buyerContactsOf, licenseMailContext, sendCustomerMail } from "../emails/emails.customer.ts";
import type { Deps } from "../infra/context.ts";
import { readSettings, vendorSetting } from "../infra/settings.ts";
import type { LicenseRow } from "../licenses/licenses.documents.ts";
import { licenseEventBase } from "../licenses/licenses.view.ts";
import type { TrialRow } from "./trials.service.ts";
import { noticeTrialEnding, noticeTrialExpired } from "./trials.vendor-notices.ts";

const SYSTEM = { type: "system" } as const;

interface Due {
  trial: TrialRow;
  license: LicenseRow;
  product: { vendorId: string; id: string; slug: string; name: string };
}

const BUY = defineMessage("Buy");
const EXTEND = defineMessage("Extend");
const CONTACT_SALES = defineMessage("Contact sales");

async function emailBuyer(deps: Deps, tx: Tx, due: Due, key: "trial_ending" | "trial_ended", days: number) {
  const context = await licenseMailContext(tx, deps, due.license);
  if (!context) {
    return;
  }
  const [buyer] =
    due.trial.storeCustomerId === null
      ? []
      : await tx
          .select({ email: storeCustomers.email })
          .from(storeCustomers)
          .where(
            and(
              eq(storeCustomers.vendorId, due.trial.vendorId),
              eq(storeCustomers.mode, due.trial.mode),
              eq(storeCustomers.id, due.trial.storeCustomerId),
            ),
          );
  const { switches } = context;
  const actions = [
    ...(switches.canBuy ? [{ label: BUY, url: context.storeUrl }] : []),
    ...(switches.hasPortal && due.trial.selfExtendedAt === null ? [{ label: EXTEND, url: context.portalUrl }] : []),
    ...(switches.hasContact ? [{ label: CONTACT_SALES, url: `${context.storeUrl}/contact` }] : []),
  ];
  await sendCustomerMail(tx, deps, context, {
    key,
    recipients: await buyerContactsOf(tx, due.license, buyer?.email ?? null),
    values: () => ({
      "trial.endsAt": due.trial.endsAt.toISOString().slice(0, 10),
      "trial.daysLeft": String(days),
      "store.url": context.storeUrl,
    }),
    actions,
  });
}

async function noticeEnding(deps: Deps, due: Due, days: number) {
  const now = deps.now();
  return deps.db.transaction(async (tx) => {
    const [marked] = await tx
      .update(trials)
      .set({ endingNoticedAt: now })
      .where(and(eq(trials.vendorId, due.trial.vendorId), eq(trials.id, due.trial.id), isNull(trials.endingNoticedAt)))
      .returning({ id: trials.id });
    if (!marked) {
      return false;
    }
    await recordEvent(tx, SYSTEM, {
      action: "trial.ending",
      ...licenseEventBase(due.license, now),
      data: { trialId: due.trial.id, days, endsAt: due.trial.endsAt.toISOString() },
    });
    await noticeTrialEnding(tx, due.license, due.trial, days, now);
    await emailBuyer(deps, tx, due, "trial_ending", days);
    return true;
  });
}

async function noticeEnded(deps: Deps, due: Due) {
  const now = deps.now();
  return deps.db.transaction(async (tx) => {
    const [marked] = await tx
      .update(trials)
      .set({ endedAt: now })
      .where(and(eq(trials.vendorId, due.trial.vendorId), eq(trials.id, due.trial.id), isNull(trials.endedAt)))
      .returning({ id: trials.id });
    if (!marked) {
      return false;
    }
    await recordEvent(tx, SYSTEM, {
      action: "trial.expired",
      ...licenseEventBase(due.license, now),
      data: { trialId: due.trial.id, endsAt: due.trial.endsAt.toISOString() },
    });
    await noticeTrialExpired(tx, due.license, due.trial, now);
    await emailBuyer(deps, tx, due, "trial_ended", 0);
    return true;
  });
}

export async function sendTrialNotices(deps: Deps): Promise<number> {
  const now = deps.now();
  const batch = (await readSettings(deps.db, ["licenses.jobBatchSize"]))["licenses.jobBatchSize"];
  const noticeDays = new Map<string, number>();
  let sent = 0;
  let after = "";
  for (;;) {
    const rows: Due[] = await deps.db
      .select({
        trial: trials,
        license: licenses,
        product: { vendorId: products.vendorId, id: products.id, slug: products.slug, name: products.name },
      })
      .from(trials)
      .innerJoin(
        licenses,
        and(
          eq(licenses.vendorId, trials.vendorId),
          eq(licenses.productId, trials.productId),
          eq(licenses.mode, trials.mode),
          eq(licenses.id, trials.licenseId),
        ),
      )
      .innerJoin(products, and(eq(products.vendorId, trials.vendorId), eq(products.id, trials.productId)))
      .where(
        and(
          isNull(trials.convertedAt),
          eq(licenses.status, "active"),
          isNull(trials.endedAt),
          or(isNull(trials.endingNoticedAt), lte(trials.endsAt, now)),
          gt(trials.id, after),
        ),
      )
      .orderBy(asc(trials.id))
      .limit(batch);
    for (const due of rows) {
      if (due.trial.endsAt <= now) {
        sent += (await noticeEnded(deps, due)) ? 1 : 0;
        continue;
      }
      const vendorId = due.trial.vendorId;
      const days = noticeDays.get(vendorId) ?? (await vendorSetting(deps.db, vendorId, "trials.endingNoticeDays"));
      noticeDays.set(vendorId, days);
      const daysLeft = daysUntil(due.trial.endsAt, now);
      if (daysLeft <= days) {
        sent += (await noticeEnding(deps, due, daysLeft)) ? 1 : 0;
      }
    }
    const last = rows.at(-1);
    if (rows.length < batch || !last) {
      return sent;
    }
    after = last.trial.id;
  }
}
