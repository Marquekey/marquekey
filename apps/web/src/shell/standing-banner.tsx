import { Plural, Trans } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { billingQuery, type VendorBilling } from "../billing/billing.queries.ts";
import { useCan } from "../infra/can.ts";
import { useIsCloud } from "../infra/session.ts";
import { pendingSupportQuery } from "../support-access/support-access.queries.ts";
import { cloudVendorsQuery } from "./vendor-switcher.queries.ts";

const DAY_MS = 86_400_000;
const PERCENT_BASE = 100;

export function daysUntil(iso: string | null, now: number = Date.now()): number | null {
  if (iso === null) {
    return null;
  }
  return Math.max(0, Math.ceil((new Date(iso).getTime() - now) / DAY_MS));
}

function percentOf(billing: VendorBilling) {
  const limit = billing.limits?.activeLicenses ?? 0;
  if (limit <= 0) {
    return 0;
  }
  return Math.round((billing.usage.activeLicenses * PERCENT_BASE) / limit);
}

const LINK = "font-medium underline underline-offset-2";

function Bar({
  tone,
  role,
  children,
}: {
  tone: "warning" | "destructive";
  role: "alert" | "status";
  children: React.ReactNode;
}) {
  const classes = tone === "destructive" ? "border-destructive/40 bg-destructive/8" : "border-warning/40 bg-warning/8";
  return (
    <p role={role} className={`border-b px-4 py-2 text-center text-sm ${classes}`}>
      {children}
    </p>
  );
}

function StatusBars({ status, canSeeBilling }: { status: string; canSeeBilling: boolean }) {
  const canSeeData = useCan("exports:read", "read");
  if (status === "moving") {
    return (
      <Bar tone="warning" role="status">
        <Trans>Moving to self-hosted: licenses, customers, plans and the store are frozen until the move ends.</Trans>{" "}
        {canSeeData && (
          <Link to="/organization/data" className={LINK}>
            <Trans>See the move</Trans>
          </Link>
        )}
      </Bar>
    );
  }
  if (status === "suspended") {
    return (
      <Bar tone="destructive" role="status">
        <Trans>This vendor is suspended. The dashboard and the API keys are stopped; contact the operator.</Trans>
      </Bar>
    );
  }
  if (status === "restricted") {
    return (
      <Bar tone="destructive" role="status">
        <Trans>
          This vendor is restricted: the payment is overdue and the active licenses are over the plan. You can read
          everything but not create new live licenses.
        </Trans>{" "}
        {canSeeBilling && (
          <Link to="/billing" className={LINK}>
            <Trans>Open Billing</Trans>
          </Link>
        )}
      </Bar>
    );
  }
  if (status === "read_only") {
    return (
      <Bar tone="destructive" role="status">
        <Trans>This vendor is read-only because the payment is overdue. Your instances keep working.</Trans>{" "}
        {canSeeBilling && (
          <Link to="/billing" className={LINK}>
            <Trans>Update the payment</Trans>
          </Link>
        )}
      </Bar>
    );
  }
  return null;
}

function BillingBars({ billing }: { billing: VendorBilling }) {
  const days = daysUntil(billing.overLimitGraceEndsAt);
  const readOnlyDays = daysUntil(billing.readOnlyAt);
  const percent = percentOf(billing);
  const isPastDue = billing.subscription?.pastDueSince != null && billing.status === "active";
  const isOver = billing.overLimitSince !== null;
  const showsGrace = isOver && billing.status !== "restricted";
  const isNearing = !isOver && billing.noticePercent !== null && percent >= billing.noticePercent;
  return (
    <>
      {isPastDue && (
        <Bar tone="warning" role="status">
          {readOnlyDays === null ? (
            <Trans>The last payment failed.</Trans>
          ) : (
            <Plural
              value={readOnlyDays}
              one="The last payment failed. The vendor turns read-only in # day."
              other="The last payment failed. The vendor turns read-only in # days."
            />
          )}{" "}
          <Link to="/billing" className={LINK}>
            <Trans>Update the payment</Trans>
          </Link>
        </Bar>
      )}
      {showsGrace && days !== null && (
        <Bar tone="warning" role="status">
          {days > 0 ? (
            <Plural
              value={days}
              one="The active licenses are over the plan. New live licenses stop in # day."
              other="The active licenses are over the plan. New live licenses stop in # days."
            />
          ) : (
            <Trans>The active licenses are over the plan. New live licenses are stopped.</Trans>
          )}{" "}
          <Link to="/billing" className={LINK}>
            <Trans>Choose a larger plan</Trans>
          </Link>
        </Bar>
      )}
      {isNearing && (
        <Bar tone="warning" role="status">
          <Trans>You use {percent}% of the active licenses of your plan.</Trans>{" "}
          <Link to="/billing" className={LINK}>
            <Trans>See the plans</Trans>
          </Link>
        </Bar>
      )}
    </>
  );
}

function SupportBar() {
  const canManage = useCan("support_access:read", "read");
  const pending = useQuery({ ...pendingSupportQuery, enabled: canManage });
  if (!canManage || !pending.data) {
    return null;
  }
  return (
    <Bar tone="warning" role="status">
      <Plural
        value={pending.data}
        one="The operator asked for read access to your data (# request)."
        other="The operator asked for read access to your data (# requests)."
      />{" "}
      <Link to="/organization/support-access" className={LINK}>
        <Trans>Review</Trans>
      </Link>
    </Bar>
  );
}

export function StandingBanner({ vendorId }: { vendorId: string | null }) {
  const isCloud = useIsCloud();
  const cloud = useQuery({ ...cloudVendorsQuery, enabled: isCloud });
  const canSeeBilling = useCan("billing:read", "read");
  const billing = useQuery({ ...billingQuery, enabled: cloud.isSuccess && canSeeBilling });
  if (!cloud.isSuccess) {
    return null;
  }
  const status = cloud.data.data.find((vendor) => vendor.id === vendorId)?.status ?? "active";
  return (
    <>
      <StatusBars status={status} canSeeBilling={canSeeBilling} />
      {billing.data && <BillingBars billing={billing.data} />}
      <SupportBar />
    </>
  );
}
