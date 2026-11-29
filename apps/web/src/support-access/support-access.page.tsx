import { msg } from "@lingui/core/macro";
import { Plural, Trans, useLingui } from "@lingui/react/macro";
import type { Permission } from "@marquekey/platform/roles";
import { Button } from "@marquekey/ui/button.tsx";
import { ConfirmButton } from "@marquekey/ui/confirm-dialog.tsx";
import { FormError } from "@marquekey/ui/form.tsx";
import { formatDateTime } from "@marquekey/ui/format.ts";
import { PageHeader } from "@marquekey/ui/page-header.tsx";
import { LoadingOrError } from "@marquekey/ui/page-state.tsx";
import { useInfiniteQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { LifeBuoy } from "lucide-react";
import { api } from "../infra/api.ts";
import { useCan } from "../infra/can.ts";
import { LoadMore } from "../infra/load-more.tsx";
import { itemsOf } from "../infra/paged.ts";
import type { NavEntry } from "../infra/pages.ts";
import { useReauth } from "../infra/reauth.tsx";
import { GrantStateBadge } from "./support-access.badge.tsx";
import { SUPPORT_ACCESS_KEY, type SupportGrant, supportGrantsQuery } from "./support-access.queries.ts";

export const route = "/organization/support-access";

export const permission: Permission = "support_access:read";

export const nav: NavEntry = { section: "organization", label: msg`Support access`, icon: LifeBuoy, isCloudOnly: true };

function GrantCard({ grant }: { grant: SupportGrant }) {
  const { t } = useLingui();
  const withReauth = useReauth();
  const queryClient = useQueryClient();
  const canManage = useCan("support_access:manage", "write", "live");
  const refresh = () => queryClient.invalidateQueries({ queryKey: SUPPORT_ACCESS_KEY });
  const approve = useMutation({
    mutationFn: () => withReauth(() => api("POST", `/v1/cloud/support-access/${grant.id}/approve`)),
    onSuccess: refresh,
  });
  const revoke = useMutation({
    mutationFn: () => api("DELETE", `/v1/cloud/support-access/${grant.id}`),
    onSuccess: refresh,
  });
  return (
    <li className="flex flex-col gap-3 rounded-xl border bg-card p-4 sm:p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="break-words font-medium">{grant.reason}</p>
          <p className="text-muted-foreground text-sm">
            <Trans>
              Asked by <span translate="no">{grant.operatorEmail}</span> on {formatDateTime(grant.requestedAt)} for
            </Trans>{" "}
            <Plural value={grant.durationHours} one="# hour" other="# hours" />
          </p>
          {grant.state === "active" && (
            <p className="text-muted-foreground text-sm">
              <Trans>Runs until {formatDateTime(grant.expiresAt)}</Trans>
            </p>
          )}
        </div>
        <GrantStateBadge state={grant.state} pendingLabel={t`Waiting for you`} />
      </div>
      {canManage && (grant.state === "pending" || grant.state === "active") && (
        <div className="flex flex-wrap gap-2">
          {grant.state === "pending" && (
            <Button isLoading={approve.isPending} onClick={() => approve.mutate()}>
              <Trans>Approve</Trans>
            </Button>
          )}
          <ConfirmButton
            variant="outline"
            title={grant.state === "pending" ? t`Reject this request?` : t`Revoke this access?`}
            description={
              grant.state === "pending"
                ? t`The operator will not be able to read anything.`
                : t`The next request of the operator fails right away.`
            }
            confirmLabel={grant.state === "pending" ? t`Reject` : t`Revoke`}
            onConfirm={() => revoke.mutate()}
          >
            {grant.state === "pending" ? <Trans>Reject</Trans> : <Trans>Revoke</Trans>}
          </ConfirmButton>
        </div>
      )}
      <FormError error={approve.error ?? revoke.error} />
    </li>
  );
}

function GrantList({ items }: { items: SupportGrant[] }) {
  if (items.length === 0) {
    return (
      <p className="text-muted-foreground text-sm">
        <Trans>The operator has not asked for access.</Trans>
      </p>
    );
  }
  return (
    <ul className="flex flex-col gap-3">
      {items.map((grant) => (
        <GrantCard key={grant.id} grant={grant} />
      ))}
    </ul>
  );
}

export function Page() {
  const { t } = useLingui();
  const grants = useInfiniteQuery(supportGrantsQuery);
  const items = itemsOf(grants.data);
  return (
    <div className="flex max-w-3xl flex-col gap-6">
      <title>{t`Support access`}</title>
      <PageHeader
        icon={LifeBuoy}
        title={t`Support access`}
        description={t`The operator of this cloud can ask to read your data to help you. Nothing is readable until an owner approves it. The access is read-only, never includes exports, billing, secrets or roots, and every view is recorded in your events.`}
      />
      {grants.isPending || grants.error ? <LoadingOrError error={grants.error} /> : <GrantList items={items} />}
      <LoadMore list={grants} />
    </div>
  );
}
