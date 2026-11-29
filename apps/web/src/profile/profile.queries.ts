import { authRequest } from "@marquekey/ui/api-error.ts";
import { queryOptions } from "@tanstack/react-query";
import { pagedQuery } from "../infra/paged.ts";

export interface SessionItem {
  id: string;
  kind: "web" | "cli";
  userAgent: string | null;
  approximateIp: string | null;
  lastActiveAt: string;
  isCurrent: boolean;
}

export interface Passkey {
  id: string;
  name: string;
  createdAt: string;
}

export const SESSIONS_KEY = ["sessions"] as const;
const PASSKEYS_KEY = ["passkeys"] as const;

export const sessionsQuery = pagedQuery<SessionItem>(SESSIONS_KEY, "/v1/sessions");

export const passkeysQuery = queryOptions({
  queryKey: PASSKEYS_KEY,
  queryFn: () => authRequest<Passkey[]>("GET", "/passkey/list-user-passkeys"),
});

export const INSTANCE_LANGUAGE = "";

export function accountChanges(
  input: { name: string; locale: string },
  current: { name: string; locale: string | null },
) {
  const currentLocale = current.locale ?? INSTANCE_LANGUAGE;
  return {
    name: input.name,
    ...(input.locale === currentLocale ? {} : { locale: input.locale === INSTANCE_LANGUAGE ? null : input.locale }),
  };
}
