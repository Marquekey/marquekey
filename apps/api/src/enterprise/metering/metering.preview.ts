import { licenses } from "@marquekey/db/licenses";
import { usageMeters } from "@marquekey/db/meters";
import { usagePeriods } from "@marquekey/db/usage";
import { defineMessage, resolveLocale, SOURCE_LOCALE } from "@marquekey/i18n";
import { formatMoney } from "@marquekey/platform/money";
import { addDays } from "@marquekey/platform/time";
import { and, eq, gt, lte } from "drizzle-orm";
import { capabilityStatus } from "../../capabilities/capabilities.service.ts";
import { licenseMailContext, managersOf, sendCustomerMailOnce } from "../../emails/emails.customer.ts";
import type { Deps, Principal } from "../../infra/context.ts";
import { failureOf } from "../../infra/errors.ts";
import { translate } from "../../infra/i18n.ts";
import { readVendorSettings } from "../../infra/settings.ts";
import { currenciesOf, periodCharge, viewsOf, visiblePeriod } from "../../usage/usage.view.ts";

const ESTIMATE_BASED_ON_REPORTS = defineMessage("an estimate based on the usage reported so far");
const ESTIMATE_CARRIED = defineMessage("an estimate: no instance reported, so the last usage reported is carried over");
const ESTIMATE_SKIPPED = defineMessage("an estimate: no instance reported, so this period counts no usage");
const BILLED_SEPARATELY = defineMessage("It will be billed separately at period close.");
const BILLED_WITH_RENEWAL = defineMessage("It will be added to your renewal invoice.");

function isBilledSeparately(period: { disputedAt: Date | null; disputeResolvedAt: Date | null }, graceHours: number) {
  return period.disputedAt !== null && period.disputeResolvedAt === null ? true : graceHours > 0;
}

export async function previewPeriod(deps: Deps, principal: Principal, id: string) {
  const { period, meter } = await visiblePeriod(deps.db, principal, id, undefined, "read");
  const settings = await readVendorSettings(deps.db, period.vendorId, ["metering.lateReportGraceHours"]);
  const charge = periodCharge(period);
  const [view] = await viewsOf(deps.db, [{ period, meter }]);
  return {
    periodId: period.id,
    status: period.status,
    estimated: period.estimated,
    closesAt: period.endsAt.toISOString(),
    observedMax: period.observedMax,
    overrideValue: period.overrideValue,
    included: period.included,
    prepaidQuantity: period.prepaidQuantity,
    overageUnits: charge.overageUnits,
    unitPrice: charge.unitPrice,
    amount: charge.amount,
    currency: view?.currency ?? "usd",
    isBilledSeparately: isBilledSeparately(period, settings["metering.lateReportGraceHours"]),
  };
}

export async function sendUsagePreviews(deps: Deps, vendorId: string): Promise<number> {
  const now = deps.now();
  const settings = await readVendorSettings(deps.db, vendorId, [
    "metering.previewDaysBefore",
    "metering.lateReportGraceHours",
    "metering.offlinePolicy",
  ]);
  const estimate = settings["metering.offlinePolicy"] === "skip" ? ESTIMATE_SKIPPED : ESTIMATE_CARRIED;
  const days = settings["metering.previewDaysBefore"];
  if (days === 0 || (await capabilityStatus(deps, "usage.metering", vendorId)) !== "enabled") {
    return 0;
  }
  const due = await deps.db
    .select({ period: usagePeriods, license: licenses })
    .from(usagePeriods)
    .innerJoin(
      licenses,
      and(
        eq(licenses.vendorId, usagePeriods.vendorId),
        eq(licenses.productId, usagePeriods.productId),
        eq(licenses.mode, usagePeriods.mode),
        eq(licenses.id, usagePeriods.licenseId),
      ),
    )
    .innerJoin(
      usageMeters,
      and(eq(usageMeters.vendorId, usagePeriods.vendorId), eq(usageMeters.id, usagePeriods.meterId)),
    )
    .where(
      and(
        eq(usagePeriods.vendorId, vendorId),
        eq(usagePeriods.status, "open"),
        gt(usagePeriods.endsAt, now),
        lte(usagePeriods.endsAt, addDays(now, days)),
        eq(licenses.status, "active"),
      ),
    );
  const currencies = await currenciesOf(
    deps.db,
    due.map((row) => row.period),
  );
  let sent = 0;
  for (const { period, license } of due) {
    const charge = periodCharge(period);
    if (period.subscriptionId === null || charge.amount === null || charge.amount <= 0) {
      continue;
    }
    const amount = charge.amount;
    const currency = currencies.get(period.productId) ?? "usd";
    try {
      const isSent = await deps.db.transaction(async (tx) => {
        const context = await licenseMailContext(tx, deps, license);
        if (!context) {
          return false;
        }
        return sendCustomerMailOnce(tx, deps, context, period.id, {
          key: "usage_preview",
          recipients: await managersOf(tx, license),
          values: (contact) => {
            const locale = resolveLocale(contact.locale) ?? SOURCE_LOCALE;
            return {
              "usage.amount": formatMoney(amount, currency, contact.locale),
              "usage.estimated": translate(locale, period.estimated ? estimate : ESTIMATE_BASED_ON_REPORTS),
              "usage.billedSeparately": translate(
                locale,
                isBilledSeparately(period, settings["metering.lateReportGraceHours"])
                  ? BILLED_SEPARATELY
                  : BILLED_WITH_RENEWAL,
              ),
              "period.endsAt": period.endsAt.toISOString().slice(0, 10),
              "portal.url": context.portalUrl,
            };
          },
        });
      });
      sent += isSent ? 1 : 0;
    } catch (error) {
      deps.log("usage.preview_failed", { vendorId, periodId: period.id, ...failureOf(error) });
    }
  }
  return sent;
}
