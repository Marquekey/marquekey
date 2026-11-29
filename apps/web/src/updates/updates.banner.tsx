import { Trans, useLingui } from "@lingui/react/macro";
import { Button } from "@marquekey/ui/button.tsx";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { X } from "lucide-react";
import { useState } from "react";
import { canDismissUpdate, dismissUpdate, isUpdateDismissed, updateNoticeStorage } from "./updates.notice.ts";
import { PriorityTag } from "./updates.priority.tsx";
import { updatesQuery } from "./updates.queries.ts";

const RECHECK_MS = 15 * 60_000;

export function UpdateBanner() {
  const { t } = useLingui();
  const updates = useQuery({ ...updatesQuery, refetchInterval: RECHECK_MS });
  const [dismissed, setDismissed] = useState<string | null>(null);
  const available = updates.data?.available;
  if (!available || updates.data?.panel.reason === "cloud") {
    return null;
  }
  const storage = updateNoticeStorage();
  const isHidden =
    canDismissUpdate(available) && (dismissed === available.version || isUpdateDismissed(storage, available));
  if (isHidden) {
    return null;
  }
  const version = available.version;
  return (
    <div
      role="status"
      className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1 border-b bg-muted px-4 py-2 text-sm"
    >
      <PriorityTag priority={available.priority} />
      <p className="min-w-0 text-center">
        <Trans>
          Version{" "}
          <span translate="no" className="font-medium tabular-nums">
            {version}
          </span>{" "}
          is available.{" "}
          <Link to="/organization/updates" className="font-medium underline underline-offset-2">
            See the update
          </Link>
        </Trans>
      </p>
      {canDismissUpdate(available) && (
        <Button
          variant="ghost"
          size="icon-md"
          aria-label={t`Dismiss`}
          onClick={() => {
            dismissUpdate(storage, available);
            setDismissed(version);
          }}
        >
          <X aria-hidden="true" />
        </Button>
      )}
    </div>
  );
}
