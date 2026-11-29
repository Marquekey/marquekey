import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import type { Permission } from "@marquekey/platform/roles";
import { Badge } from "@marquekey/ui/badge.tsx";
import { Button } from "@marquekey/ui/button.tsx";
import { FormError } from "@marquekey/ui/form.tsx";
import { formatDate } from "@marquekey/ui/format.ts";
import { PageHeader } from "@marquekey/ui/page-header.tsx";
import { Select } from "@marquekey/ui/select.tsx";
import { Table, TableHead, TableRow, TableState, Td, Th } from "@marquekey/ui/table.tsx";
import { useInfiniteQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Repeat } from "lucide-react";
import { useState } from "react";
import { api } from "../infra/api.ts";
import { useCanOn } from "../infra/can.ts";
import { LoadMore } from "../infra/load-more.tsx";
import { itemsOf } from "../infra/paged.ts";
import type { NavEntry } from "../infra/pages.ts";
import { useProductScope } from "../infra/product-scope.ts";
import { STATUS_TONE, useStatusLabels } from "./subscriptions.labels.ts";
import {
  SUBSCRIPTION_STATUSES,
  SUBSCRIPTIONS_KEY,
  type Subscription,
  type SubscriptionStatus,
  subscriptionsQuery,
} from "./subscriptions.queries.ts";

export const route = "/sales/subscriptions";

export const permission: Permission = "store:manage";

export const nav: NavEntry = { section: "sales", label: msg`Subscriptions`, icon: Repeat };

function useLabels() {
  const { t } = useLingui();
  return {
    status: useStatusLabels(),
    kind: { license: t`License`, support: t`Support`, reseller: t`Reseller` },
  };
}

export function Page() {
  const { t } = useLingui();
  const labels = useLabels();
  const productId = useProductScope();
  const canManageOn = useCanOn();
  const queryClient = useQueryClient();
  const [status, setStatus] = useState<SubscriptionStatus | "">("");
  const subscriptions = useInfiniteQuery(subscriptionsQuery(productId, status));
  const items = itemsOf(subscriptions.data);
  const sync = useMutation({
    mutationFn: (subscription: Subscription) => api("POST", `/v1/subscriptions/${subscription.id}/sync`),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: SUBSCRIPTIONS_KEY }),
  });
  return (
    <>
      <title>{t`Subscriptions`}</title>
      <PageHeader
        icon={Repeat}
        title={t`Subscriptions`}
        description={t`Recurring payments in Stripe. If one is not synced, read it again from Stripe with Sync now.`}
      />
      <div className="mb-4 w-full sm:w-48">
        <Select
          aria-label={t`Status`}
          value={status}
          onChange={(event) => setStatus(event.target.value as SubscriptionStatus | "")}
        >
          <option value="">{t`Any status`}</option>
          {SUBSCRIPTION_STATUSES.map((key) => (
            <option key={key} value={key}>
              {labels.status[key]}
            </option>
          ))}
        </Select>
      </div>
      <FormError error={sync.error} />
      <Table label={t`Subscriptions`}>
        <TableHead>
          <tr>
            <Th>
              <Trans>Type</Trans>
            </Th>
            <Th>
              <Trans>Status</Trans>
            </Th>
            <Th>
              <Trans>Current period ends</Trans>
            </Th>
            <Th>
              <Trans>License</Trans>
            </Th>
            <Th>
              <Trans>Sync</Trans>
            </Th>
            <Th align="end">
              <span className="sr-only">
                <Trans>Actions</Trans>
              </span>
            </Th>
          </tr>
        </TableHead>
        <tbody>
          <TableState
            columns={6}
            isLoading={subscriptions.isPending}
            error={subscriptions.error}
            isEmpty={items.length === 0}
            emptyIcon={Repeat}
            emptyTitle={t`No subscriptions yet`}
            emptyDescription={t`A subscription appears here when a customer pays for a recurring plan.`}
          />
          {items.map((subscription) => (
            <TableRow key={subscription.id}>
              <Td className="whitespace-nowrap">{labels.kind[subscription.kind]}</Td>
              <Td>
                <Badge tone={STATUS_TONE[subscription.status]} hasGlyph>
                  {labels.status[subscription.status]}
                </Badge>
                {subscription.cancelAtPeriodEnd && (
                  <span className="mt-1 block text-muted-foreground text-xs">
                    <Trans>Ends with this period</Trans>
                  </span>
                )}
                {subscription.lastPaymentError && (
                  <span className="mt-1 block max-w-64 text-destructive text-xs">{subscription.lastPaymentError}</span>
                )}
              </Td>
              <Td className="whitespace-nowrap">
                {subscription.currentPeriodEnd ? formatDate(subscription.currentPeriodEnd) : "-"}
              </Td>
              <Td>
                {subscription.licenseId ? (
                  <Link to={`/licenses/${subscription.licenseId}`} className="underline-offset-4 hover:underline">
                    <Trans>Open</Trans>
                  </Link>
                ) : (
                  "-"
                )}
              </Td>
              <Td>
                {subscription.isSynced ? (
                  <Badge tone="success" hasGlyph>
                    <Trans>Synced</Trans>
                  </Badge>
                ) : (
                  <Badge tone="warning" hasGlyph>
                    <Trans>Not synced</Trans>
                  </Badge>
                )}
              </Td>
              <Td align="end" className="whitespace-nowrap">
                {canManageOn("store:manage", subscription.productId) && (
                  <Button
                    variant="outline"
                    size="sm"
                    isLoading={sync.isPending && sync.variables?.id === subscription.id}
                    onClick={() => sync.mutate(subscription)}
                  >
                    <Trans>Sync now</Trans>
                  </Button>
                )}
              </Td>
            </TableRow>
          ))}
        </tbody>
      </Table>
      <LoadMore list={subscriptions} />
    </>
  );
}
