import { Trans, useLingui } from "@lingui/react/macro";
import { Button } from "@marquekey/ui/button.tsx";
import { Card, CardContent } from "@marquekey/ui/card.tsx";
import { EmptyState } from "@marquekey/ui/empty-state.tsx";
import { Field, FormError } from "@marquekey/ui/form.tsx";
import { PageHeader } from "@marquekey/ui/page-header.tsx";
import { LoadingOrError } from "@marquekey/ui/page-state.tsx";
import { Select } from "@marquekey/ui/select.tsx";
import { TabPanel, Tabs } from "@marquekey/ui/tabs.tsx";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { Bell, BellOff, CheckCheck } from "lucide-react";
import { useId } from "react";
import {
  GROUP_LABELS,
  NOTIFICATIONS_TABS_ID,
  NotificationItem,
  NotificationsTabs,
  SEVERITY,
} from "./notifications.components.tsx";
import {
  type InboxFilters,
  inboxQuery,
  unreadCountQuery,
  useMarkAllRead,
  useOpenNotification,
} from "./notifications.queries.ts";
import { filtersOf, searchOf, validateInboxSearch } from "./notifications.search.ts";

export const route = "/notifications";

export const operation = "notifications.list";

export const validateSearch = validateInboxSearch;

export function Page() {
  const { t, i18n } = useLingui();
  const severityId = useId();
  const groupId = useId();
  const filterId = useId();
  const navigate = useNavigate();
  const filters = filtersOf(validateInboxSearch(useSearch({ strict: false })));
  const setFilters = (next: InboxFilters) => void navigate({ to: ".", search: searchOf(next), replace: true });
  const { isUnreadOnly } = filters;
  const { open, error: openError } = useOpenNotification();
  const markAllRead = useMarkAllRead();
  const unread = useQuery(unreadCountQuery);
  const notifications = useInfiniteQuery(inboxQuery(filters));
  const items = notifications.data?.pages.flatMap((page) => page.data) ?? [];
  return (
    <>
      <title>{t`Notifications`}</title>
      <PageHeader
        icon={Bell}
        title={t`Notifications`}
        description={t`Certificates, limits, takeovers, webhooks and backups that need your attention.`}
      />
      <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
        <NotificationsTabs value="inbox" />
        <Tabs
          label={t`Filter notifications`}
          idBase={filterId}
          value={isUnreadOnly ? "unread" : "all"}
          onChange={(next) => setFilters({ ...filters, isUnreadOnly: next === "unread" })}
          tabs={[
            { value: "all", label: t`All` },
            { value: "unread", label: t({ message: "Unread", context: "filter" }) },
          ]}
        />
      </div>
      <TabPanel idBase={NOTIFICATIONS_TABS_ID} value="inbox">
        <Card>
          <CardContent className="flex flex-col gap-4">
            <div className="flex flex-wrap items-end gap-3">
              <Field label={t`Severity`} htmlFor={severityId}>
                <Select
                  id={severityId}
                  value={filters.severity}
                  onChange={(event) =>
                    setFilters({ ...filters, severity: event.target.value as InboxFilters["severity"] })
                  }
                >
                  <option value="">{t`Any severity`}</option>
                  {Object.entries(SEVERITY).map(([value, { label }]) => (
                    <option key={value} value={value}>
                      {i18n._(label)}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label={t`Group`} htmlFor={groupId}>
                <Select
                  id={groupId}
                  value={filters.group}
                  onChange={(event) => setFilters({ ...filters, group: event.target.value as InboxFilters["group"] })}
                >
                  <option value="">{t`Any group`}</option>
                  {Object.entries(GROUP_LABELS).map(([value, label]) => (
                    <option key={value} value={value}>
                      {i18n._(label)}
                    </option>
                  ))}
                </Select>
              </Field>
              <Button
                variant="outline"
                className="ml-auto"
                disabled={(unread.data?.count ?? 0) === 0}
                isLoading={markAllRead.isPending}
                onClick={() => markAllRead.mutate()}
              >
                <CheckCheck />
                <Trans>Mark all as read</Trans>
              </Button>
            </div>
            <FormError error={notifications.error ?? openError ?? markAllRead.error} />
            <TabPanel idBase={filterId} value={isUnreadOnly ? "unread" : "all"} className="flex flex-col gap-4">
              {notifications.isPending && <LoadingOrError error={null} />}
              {items.length > 0 && (
                <ul className="divide-y overflow-hidden rounded-xl border bg-card" aria-label={t`Notifications`}>
                  {items.map((notification) => (
                    <li key={notification.id}>
                      <NotificationItem notification={notification} onOpen={open} />
                    </li>
                  ))}
                </ul>
              )}
              {items.length === 0 && !notifications.isPending && (
                <EmptyState
                  icon={isUnreadOnly ? CheckCheck : BellOff}
                  title={isUnreadOnly ? t`You are all caught up` : t`No notifications`}
                  description={t`New notifications will show up here.`}
                  action={
                    isUnreadOnly && (
                      <Button variant="outline" onClick={() => setFilters({ ...filters, isUnreadOnly: false })}>
                        <Trans>Show all</Trans>
                      </Button>
                    )
                  }
                />
              )}
              {notifications.hasNextPage && (
                <div>
                  <Button
                    variant="outline"
                    isLoading={notifications.isFetchingNextPage}
                    onClick={() => void notifications.fetchNextPage()}
                  >
                    <Trans>Load more</Trans>
                  </Button>
                </div>
              )}
            </TabPanel>
          </CardContent>
        </Card>
      </TabPanel>
    </>
  );
}
