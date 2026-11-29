import { Trans, useLingui } from "@lingui/react/macro";
import { Button } from "@marquekey/ui/button.tsx";
import { FormError } from "@marquekey/ui/form.tsx";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Bell } from "lucide-react";
import { type SyntheticEvent, useId, useRef, useState } from "react";
import { NotificationItem } from "./notifications.components.tsx";
import { latestQuery, unreadCountQuery, useMarkAllRead, useOpenNotification } from "./notifications.queries.ts";

const MAX_BADGE = 99;
const PANEL_WIDTH_PX = 384;
const PANEL_MARGIN_PX = 16;
const PANEL_GAP_PX = 8;

function placeBelow(panel: HTMLElement, anchor: HTMLElement) {
  const box = anchor.getBoundingClientRect();
  const width = Math.min(PANEL_WIDTH_PX, window.innerWidth - PANEL_MARGIN_PX * 2);
  const left = Math.min(Math.max(PANEL_MARGIN_PX, box.right - width), window.innerWidth - width - PANEL_MARGIN_PX);
  panel.style.width = `${width}px`;
  panel.style.left = `${left}px`;
  panel.style.top = `${box.bottom + PANEL_GAP_PX}px`;
}

export function NotificationBell() {
  const { t } = useLingui();
  const popoverId = useId();
  const buttonRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLElement>(null);
  const [isOpen, setIsOpen] = useState(false);
  const unread = useQuery(unreadCountQuery);
  const latest = useQuery(latestQuery(isOpen));
  const { open, error: openError } = useOpenNotification();
  const markAllRead = useMarkAllRead();
  const count = unread.data?.count ?? 0;
  const close = () => popoverRef.current?.hidePopover();
  const toggled = (event: SyntheticEvent<HTMLElement, ToggleEvent>) => {
    setIsOpen(event.nativeEvent.newState === "open");
  };
  const beforeToggled = (event: SyntheticEvent<HTMLElement, ToggleEvent>) => {
    if (event.nativeEvent.newState === "open" && buttonRef.current) {
      placeBelow(event.currentTarget, buttonRef.current);
    }
  };
  return (
    <>
      <Button
        ref={buttonRef}
        type="button"
        variant="ghost"
        size="icon-sm"
        popoverTarget={popoverId}
        aria-label={count > 0 ? t`Notifications, ${count} unread` : t`Notifications`}
        className="relative"
      >
        <Bell aria-hidden="true" className="size-5" />
        {count > 0 && (
          <span className="absolute -top-1 -right-1 min-w-5 rounded-full bg-destructive px-1 text-center font-medium text-destructive-foreground text-xs leading-5">
            {count > MAX_BADGE ? `${MAX_BADGE}+` : count}
          </span>
        )}
      </Button>
      <section
        id={popoverId}
        ref={popoverRef}
        popover="auto"
        onBeforeToggle={beforeToggled}
        onToggle={toggled}
        aria-labelledby={`${popoverId}-title`}
        className="fixed inset-auto m-0 max-h-[min(36rem,calc(100dvh-5rem))] overflow-y-auto overscroll-contain rounded-xl border bg-card p-0 text-card-foreground shadow-xl"
      >
        <div className="flex items-center justify-between gap-2 border-b px-3 py-2">
          <h2 id={`${popoverId}-title`} className="font-semibold text-sm">
            <Trans>Notifications</Trans>
          </h2>
          <Button
            variant="link"
            size="sm"
            className="h-auto px-0"
            disabled={count === 0}
            isLoading={markAllRead.isPending}
            onClick={() => markAllRead.mutate()}
          >
            <Trans>Mark all as read</Trans>
          </Button>
        </div>
        <div className="px-3 empty:hidden">
          <FormError error={latest.error ?? openError ?? markAllRead.error} />
        </div>
        {latest.isPending && isOpen && (
          <p role="status" className="px-3 py-6 text-center text-muted-foreground text-sm">
            <Trans>Loading…</Trans>
          </p>
        )}
        <ul className="divide-y" aria-label={t`Latest notifications`}>
          {latest.data?.data.map((notification) => (
            <li key={notification.id}>
              <NotificationItem
                notification={notification}
                onOpen={(item) => {
                  close();
                  void open(item);
                }}
              />
            </li>
          ))}
        </ul>
        {latest.data?.data.length === 0 && (
          <p className="px-3 py-6 text-center text-muted-foreground text-sm">
            <Trans>No notifications yet.</Trans>
          </p>
        )}
        <div className="flex items-center justify-between gap-2 border-t px-3 py-2 text-sm">
          <Link to="/notifications" onClick={close} className="text-link underline-offset-4 hover:underline">
            <Trans>View all</Trans>
          </Link>
          <Link
            to="/notifications/preferences"
            onClick={close}
            className="text-link underline-offset-4 hover:underline"
          >
            <Trans>Preferences</Trans>
          </Link>
        </div>
      </section>
    </>
  );
}
