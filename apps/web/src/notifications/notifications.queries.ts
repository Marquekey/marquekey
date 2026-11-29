import type { LiveOrTest } from "@marquekey/contracts/primitives";
import type { NoticeGroup, NoticeSeverity } from "@marquekey/platform/entries";
import { infiniteQueryOptions, queryOptions, useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { api } from "../infra/api.ts";
import { currentMode, modeStore } from "../infra/mode.ts";

export interface Notification {
  id: string;
  type: string;
  group: NoticeGroup;
  severity: NoticeSeverity;
  mode: LiveOrTest | null;
  title: string;
  text: string;
  path: string | null;
  fields: { label: string; value: string }[];
  occurredAt: string;
  isRecent: boolean;
  readAt: string | null;
}

export interface NotificationPage {
  data: Notification[];
  nextCursor: string | null;
}

interface NoticeType {
  type: string;
  description: string;
  isEligible: boolean;
  isMandatory: boolean;
  inApp: boolean;
  email: boolean;
}

export interface NoticeTypes {
  groups: { id: NoticeGroup; name: string; types: NoticeType[] }[];
}

export interface InboxFilters {
  isUnreadOnly: boolean;
  severity: NoticeSeverity | "";
  group: NoticeGroup | "";
}

const NOTIFICATIONS_KEY = ["notifications"] as const;
const NOTICE_TYPES_KEY = ["notification-types"] as const;

const UNREAD_POLL_MS = 30_000;

export const unreadCountQuery = queryOptions({
  queryKey: [...NOTIFICATIONS_KEY, "unread-count"],
  queryFn: () => api<{ count: number }>("GET", "/v1/notifications/unread-count"),
  refetchInterval: UNREAD_POLL_MS,
});

export const latestQuery = (isEnabled: boolean) =>
  queryOptions({
    queryKey: [...NOTIFICATIONS_KEY, "latest"],
    queryFn: () => api<NotificationPage>("GET", "/v1/notifications"),
    enabled: isEnabled,
  });

export const inboxQuery = (filters: InboxFilters) =>
  infiniteQueryOptions({
    queryKey: [...NOTIFICATIONS_KEY, "list", filters],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) => {
      const query = new URLSearchParams();
      if (filters.isUnreadOnly) {
        query.set("unread", "true");
      }
      if (filters.severity) {
        query.set("severity", filters.severity);
      }
      if (filters.group) {
        query.set("group", filters.group);
      }
      if (pageParam) {
        query.set("cursor", pageParam);
      }
      return api<NotificationPage>("GET", `/v1/notifications?${query}`);
    },
    getNextPageParam: (page) => page.nextCursor ?? undefined,
  });

export const noticeTypesQuery = queryOptions({
  queryKey: NOTICE_TYPES_KEY,
  queryFn: () => api<NoticeTypes>("GET", "/v1/notification-types"),
});

function dashboardPath(path: string | null): string | null {
  return path?.startsWith("/") && !path.startsWith("//") ? path : null;
}

export function switchToModeOf(notification: Pick<Notification, "mode">) {
  if (notification.mode !== null && notification.mode !== currentMode()) {
    modeStore.set(notification.mode);
  }
}

export function useOpenNotification() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const markRead = useMutation({
    mutationFn: (id: string) => api("POST", `/v1/notifications/${id}/read`),
    meta: { feedback: false },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: NOTIFICATIONS_KEY }),
  });
  async function open(notification: Notification) {
    if (!notification.readAt) {
      await markRead.mutateAsync(notification.id).catch(() => undefined);
    }
    const path = dashboardPath(notification.path);
    switchToModeOf(notification);
    if (path) {
      void navigate({ href: path });
    }
  }
  return { open, error: markRead.error };
}

export function useMarkAllRead() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => api("POST", "/v1/notifications/read-all"),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: NOTIFICATIONS_KEY }),
  });
}

export function useUpdatePreference() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (item: { eventType: string; inApp: boolean; email: boolean }) =>
      api<NoticeTypes>("PUT", "/v1/notification-preferences", { items: [item] }),
    onSuccess: (data) => queryClient.setQueryData(NOTICE_TYPES_KEY, data),
  });
}
