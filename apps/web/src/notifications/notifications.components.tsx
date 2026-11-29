import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import type { NoticeGroup, NoticeSeverity } from "@marquekey/platform/entries";
import { Badge } from "@marquekey/ui/badge.tsx";
import { FOCUS_RING } from "@marquekey/ui/button.tsx";
import { cn } from "@marquekey/ui/class-names.ts";
import { formatDate, formatDateTime, timeAgo } from "@marquekey/ui/format.ts";
import { Tabs } from "@marquekey/ui/tabs.tsx";
import { useNavigate } from "@tanstack/react-router";
import { Info, type LucideIcon, OctagonX, TriangleAlert } from "lucide-react";
import type { Notification } from "./notifications.queries.ts";

export const SEVERITY: Record<NoticeSeverity, { label: MessageDescriptor; className: string; Icon: LucideIcon }> = {
  info: { label: msg`Info`, className: "text-link", Icon: Info },
  warning: { label: msg`Warning`, className: "text-warning", Icon: TriangleAlert },
  critical: { label: msg`Critical`, className: "text-destructive", Icon: OctagonX },
};

export const GROUP_LABELS: Record<NoticeGroup, MessageDescriptor> = {
  licensing: msg`Licensing`,
  trust: msg`Keys and certificates`,
  integrations: msg`Integrations`,
  instance: msg`Instance`,
};

export const NOTIFICATIONS_TABS_ID = "notifications-sections";

export function NotificationsTabs({ value }: { value: "inbox" | "preferences" }) {
  const { t } = useLingui();
  const navigate = useNavigate();
  return (
    <Tabs
      label={t`Notifications sections`}
      idBase={NOTIFICATIONS_TABS_ID}
      value={value}
      onChange={(next) => void navigate({ to: next === "inbox" ? "/notifications" : "/notifications/preferences" })}
      tabs={[
        { value: "inbox", label: t`Inbox` },
        { value: "preferences", label: t`Preferences` },
      ]}
    />
  );
}

export function NotificationItem({
  notification,
  onOpen,
}: {
  notification: Notification;
  onOpen: (notification: Notification) => void;
}) {
  const { i18n } = useLingui();
  const { Icon, label, className } = SEVERITY[notification.severity];
  const age = notification.isRecent ? timeAgo(notification.occurredAt) : formatDate(notification.occurredAt);
  return (
    <button
      type="button"
      onClick={() => onOpen(notification)}
      className={cn(
        "flex w-full items-start gap-3 px-3 py-3 text-left text-sm hover:bg-accent",
        FOCUS_RING,
        "focus-visible:ring-inset",
      )}
      data-testid="notification"
    >
      <Icon role="img" aria-label={i18n._(label)} className={cn("mt-0.5 size-4 shrink-0", className)} />
      <span className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="flex flex-wrap items-center gap-2">
          <span className={cn("break-words", !notification.readAt && "font-semibold")}>{notification.title}</span>
          {notification.mode && (
            <Badge tone={notification.mode === "live" ? "success" : "warning"}>
              {notification.mode === "live" ? <Trans>Live</Trans> : <Trans>Test</Trans>}
            </Badge>
          )}
          {!notification.readAt && (
            <span className="sr-only">
              <Trans context="notification state">Unread</Trans>
            </span>
          )}
        </span>
        <span className="line-clamp-2 text-muted-foreground text-xs">{notification.text}</span>
        <time
          dateTime={notification.occurredAt}
          title={formatDateTime(notification.occurredAt)}
          className="text-muted-foreground text-xs"
        >
          {age}
        </time>
      </span>
      {!notification.readAt && <span aria-hidden="true" className="mt-1.5 size-2 shrink-0 rounded-full bg-primary" />}
    </button>
  );
}
