import { Trans, useLingui } from "@lingui/react/macro";
import { Badge } from "@marquekey/ui/badge.tsx";
import { Button } from "@marquekey/ui/button.tsx";
import { FormError } from "@marquekey/ui/form.tsx";
import { FormSection } from "@marquekey/ui/form-section.tsx";
import { formatDateTime } from "@marquekey/ui/format.ts";
import { Table, TableHead, TableRow, Td, Th } from "@marquekey/ui/table.tsx";
import { useInfiniteQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "../infra/api.ts";
import { LoadMore } from "../infra/load-more.tsx";
import { itemsOf } from "../infra/paged.ts";
import { useReauth } from "../infra/reauth.tsx";
import { SESSIONS_KEY, sessionsQuery } from "./profile.queries.ts";

export function SessionsSection() {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const withReauth = useReauth();
  const sessions = useInfiniteQuery(sessionsQuery);
  const refresh = () => queryClient.invalidateQueries({ queryKey: SESSIONS_KEY });
  const revoke = useMutation({
    mutationFn: (id: string) => withReauth(() => api("DELETE", `/v1/sessions/${id}`)),
    onSuccess: refresh,
  });
  const revokeOthers = useMutation({
    mutationFn: () => withReauth(() => api("POST", "/v1/sessions/revoke-others")),
    onSuccess: refresh,
  });
  const items = itemsOf(sessions.data);

  return (
    <FormSection title={t`Sessions`} description={t`Where your account is signed in, in the dashboard and in the CLI.`}>
      <Table label={t`Sessions`}>
        <TableHead>
          <tr>
            <Th>
              <Trans>Device</Trans>
            </Th>
            <Th>
              <Trans>Approximate address</Trans>
            </Th>
            <Th>
              <Trans>Last active</Trans>
            </Th>
            <Th align="end">
              <span className="sr-only">
                <Trans>Actions</Trans>
              </span>
            </Th>
          </tr>
        </TableHead>
        <tbody>
          {items.map((session) => (
            <TableRow key={session.id}>
              <Td className="max-w-72">
                <span className="flex items-center gap-2">
                  {session.kind === "cli" ? (
                    <Badge>
                      <Trans>CLI</Trans>
                    </Badge>
                  ) : null}
                  <span className="truncate">{session.userAgent ?? t`Unknown browser`}</span>
                  {session.isCurrent && (
                    <Badge tone="success">
                      <Trans>This session</Trans>
                    </Badge>
                  )}
                </span>
              </Td>
              <Td className="tabular-nums">{session.approximateIp ?? "-"}</Td>
              <Td className="whitespace-nowrap">{formatDateTime(session.lastActiveAt)}</Td>
              <Td align="end">
                {!session.isCurrent && (
                  <Button variant="ghost" size="sm" onClick={() => revoke.mutate(session.id)}>
                    <Trans>Sign out</Trans>
                  </Button>
                )}
              </Td>
            </TableRow>
          ))}
        </tbody>
      </Table>
      <LoadMore list={sessions} />
      <FormError error={sessions.error ?? revoke.error ?? revokeOthers.error} />
      {items.length > 1 && (
        <Button
          variant="outline"
          className="self-start"
          isLoading={revokeOthers.isPending}
          onClick={() => revokeOthers.mutate()}
        >
          <Trans>Sign out every other session</Trans>
        </Button>
      )}
    </FormSection>
  );
}
