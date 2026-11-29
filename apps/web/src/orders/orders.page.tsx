import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { formatMoney } from "@marquekey/platform/money";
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
import { Receipt } from "lucide-react";
import { useState } from "react";
import { api } from "../infra/api.ts";
import { useCanOn, useSubject } from "../infra/can.ts";
import { LoadMore } from "../infra/load-more.tsx";
import { itemsOf } from "../infra/paged.ts";
import type { NavEntry } from "../infra/pages.ts";
import { useProductScope } from "../infra/product-scope.ts";
import { CustomerName } from "../licenses/licenses.names.tsx";
import { ORDER_STATUSES, ORDERS_KEY, type Order, type OrderStatus, ordersQuery } from "./orders.queries.ts";

export const route = "/sales/orders";

export const permission: Permission = "store:manage";

export const nav: NavEntry = { section: "sales", label: msg`Orders`, icon: Receipt };

const STATUS_TONE = {
  pending: "neutral",
  paid: "success",
  expired: "neutral",
  failed: "destructive",
  mismatch: "warning",
  refunded: "neutral",
} as const;

function useLabels() {
  const { t } = useLingui();
  return {
    status: {
      pending: t`Pending`,
      paid: t`Paid`,
      expired: t`Expired`,
      failed: t`Failed`,
      mismatch: t`Needs attention`,
      refunded: t`Refunded`,
    } satisfies Record<OrderStatus, string>,
    kind: {
      subscription: t`Subscription`,
      change: t`Plan change`,
      perpetual: t`Perpetual`,
      perpetual_extension: t`Perpetual extension`,
      support: t`Support`,
      payment_link: t`Payment link`,
      reseller: t`Reseller`,
    } as Record<string, string>,
    reason: {
      plan_archived: t`The plan was archived after the order was placed.`,
      charge_mismatch: t`Stripe charged a different amount than the quote.`,
      duplicate_payment: t`The same link was paid twice. The second payment is refunded.`,
      link_canceled: t`The payment link was canceled before this payment arrived. The payment is refunded.`,
      late_payment: t`The payment arrived after the order expired and another order already took the license.`,
      stripe_disconnected: t`Stripe was disconnected before this checkout was confirmed. Check the payment in Stripe.`,
    } as Record<string, string>,
  };
}

export function Page() {
  const { t, i18n } = useLingui();
  const labels = useLabels();
  const productId = useProductScope();
  const canManageOn = useCanOn();
  const hasGrants = useSubject().grants.length > 0;
  const canReadCustomerOf = (order: Order) =>
    canManageOn("customers:manage", order.productId, "read") && (!hasGrants || order.licenseId !== null);
  const queryClient = useQueryClient();
  const [status, setStatus] = useState<OrderStatus | "">("");
  const orders = useInfiniteQuery(ordersQuery(productId, status));
  const items = itemsOf(orders.data);
  const retry = useMutation({
    mutationFn: (order: Order) => api<Order>("POST", `/v1/orders/${order.id}/retry`),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ORDERS_KEY }),
  });
  return (
    <>
      <title>{t`Orders`}</title>
      <PageHeader
        icon={Receipt}
        title={t`Orders`}
        description={t`Every purchase from the store, portal and payment links. An order that needs attention can be retried once the cause is fixed.`}
      />
      <div className="mb-4 w-full sm:w-48">
        <Select
          aria-label={t`Status`}
          value={status}
          onChange={(event) => setStatus(event.target.value as OrderStatus | "")}
        >
          <option value="">{t`Any status`}</option>
          {ORDER_STATUSES.map((key) => (
            <option key={key} value={key}>
              {labels.status[key]}
            </option>
          ))}
        </Select>
      </div>
      <FormError error={retry.error} />
      <Table label={t`Orders`}>
        <TableHead>
          <tr>
            <Th>
              <Trans>Date</Trans>
            </Th>
            <Th>
              <Trans>Customer</Trans>
            </Th>
            <Th>
              <Trans>Type</Trans>
            </Th>
            <Th align="end">
              <Trans>Amount</Trans>
            </Th>
            <Th>
              <Trans>Status</Trans>
            </Th>
            <Th>
              <Trans>License</Trans>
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
            columns={7}
            isLoading={orders.isPending}
            error={orders.error}
            isEmpty={items.length === 0}
            emptyIcon={Receipt}
            emptyTitle={t`No orders yet`}
            emptyDescription={t`Orders appear here when a customer starts a purchase.`}
          />
          {items.map((order) => (
            <TableRow key={order.id}>
              <Td className="whitespace-nowrap">{formatDate(order.createdAt)}</Td>
              <Td className="break-words font-medium">
                {canReadCustomerOf(order) ? (
                  <Link to={`/customers/${order.customerId}`} className="underline-offset-4 hover:underline">
                    <CustomerName id={order.customerId} />
                  </Link>
                ) : (
                  order.customerId
                )}
              </Td>
              <Td className="whitespace-nowrap text-muted-foreground">{labels.kind[order.kind] ?? order.kind}</Td>
              <Td align="end" className="whitespace-nowrap tabular-nums">
                {formatMoney(order.amount, order.currency, i18n.locale)}
              </Td>
              <Td>
                <Badge tone={STATUS_TONE[order.status]} hasGlyph>
                  {labels.status[order.status]}
                </Badge>
                {order.mismatchReason && (
                  <span className="mt-1 block max-w-64 text-muted-foreground text-xs">
                    {labels.reason[order.mismatchReason] ?? order.mismatchReason}
                  </span>
                )}
              </Td>
              <Td>
                {order.licenseId ? (
                  <Link to={`/licenses/${order.licenseId}`} className="underline-offset-4 hover:underline">
                    <Trans>Open</Trans>
                  </Link>
                ) : (
                  "-"
                )}
              </Td>
              <Td align="end" className="whitespace-nowrap">
                {order.isRetryable && canManageOn("store:manage", order.productId) && (
                  <Button
                    variant="outline"
                    size="sm"
                    isLoading={retry.isPending && retry.variables?.id === order.id}
                    onClick={() => retry.mutate(order)}
                  >
                    <Trans>Retry</Trans>
                  </Button>
                )}
              </Td>
            </TableRow>
          ))}
        </tbody>
      </Table>
      <LoadMore list={orders} />
    </>
  );
}
