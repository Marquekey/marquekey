import { plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { Button, buttonVariants } from "@marquekey/ui/button.tsx";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { X } from "lucide-react";
import { useState } from "react";
import { capabilitiesQuery } from "../capabilities/capabilities.queries.ts";
import { useMe } from "../infra/session.ts";
import { browserStorage, canDismiss, daysLeft, dismissNotice, isNoticeDismissed } from "./license.notice.ts";

export function OwnLicenseBanner() {
  const { t } = useLingui();
  const isOperator = useMe().user.isInstanceOperator;
  const notice = useQuery(capabilitiesQuery).data?.notice;
  const [isDismissed, setIsDismissed] = useState(false);
  const now = new Date();
  if (!notice || isDismissed || isNoticeDismissed(browserStorage(), notice, now)) {
    return null;
  }
  const days = plural(daysLeft(notice, now), { one: "# day", other: "# days" });
  return (
    <section
      aria-label={t`License notice`}
      role="status"
      className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1 border-b bg-warning/15 px-4 py-2 text-sm"
    >
      <p className="min-w-0 text-center">
        {notice.kind === "expiring" ? (
          <Trans>Your Marquekey license ends in {days}. Renew it to keep your enterprise capabilities.</Trans>
        ) : (
          <Trans>
            Your Marquekey license is in its grace period and ends in {days}. Everything keeps working until then.
          </Trans>
        )}
      </p>
      {isOperator ? (
        <Link to="/organization/license" className={buttonVariants({ size: "sm", variant: "outline" })}>
          <Trans>Go to license</Trans>
        </Link>
      ) : (
        <p className="text-muted-foreground">
          <Trans>Ask the operator of this instance to renew.</Trans>
        </p>
      )}
      {canDismiss(notice) && (
        <Button
          variant="ghost"
          size="icon-md"
          aria-label={t`Dismiss for today`}
          onClick={() => {
            dismissNotice(browserStorage(), notice, new Date());
            setIsDismissed(true);
          }}
        >
          <X aria-hidden="true" />
        </Button>
      )}
    </section>
  );
}
