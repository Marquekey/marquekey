import { Trans, useLingui } from "@lingui/react/macro";
import { Badge } from "@marquekey/ui/badge.tsx";
import { Button } from "@marquekey/ui/button.tsx";
import { Dialog } from "@marquekey/ui/dialog.tsx";
import { FormError } from "@marquekey/ui/form.tsx";
import { formatTime } from "@marquekey/ui/format.ts";
import { Table, TableHead, TableRow, TableState, Td, Th } from "@marquekey/ui/table.tsx";
import { useInfiniteQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Send } from "lucide-react";
import { api } from "../infra/api.ts";
import { useAllows } from "../infra/can.ts";
import { LoadMore } from "../infra/load-more.tsx";
import { itemsOf } from "../infra/paged.ts";
import {
  type Delivery,
  deliveriesQuery,
  listenDeliveriesQuery,
  WEBHOOKS_KEY,
  type Webhook,
} from "./webhooks.queries.ts";

const STATUS_TONE = { pending: "warning", delivered: "success", failed: "warning", dead: "destructive" } as const;

export function DeliveriesDialog({ webhook, onClose }: { webhook: Webhook | null; onClose: () => void }) {
  const { t } = useLingui();
  const canManage = useAllows("webhooks.retryDelivery");
  const queryClient = useQueryClient();
  const deliveries = useInfiniteQuery({ ...deliveriesQuery(webhook?.id ?? ""), enabled: webhook !== null });
  const items = itemsOf(deliveries.data);
  const labels = { pending: t`Pending`, delivered: t`Delivered`, failed: t`Retrying`, dead: t`Gave up` };
  const retry = useMutation({
    mutationFn: (delivery: Delivery) => api("POST", `/v1/webhook-deliveries/${delivery.id}/retry`),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: WEBHOOKS_KEY }),
  });
  return (
    <Dialog open={webhook !== null} onClose={onClose} size="screen" title={t`Deliveries`} description={webhook?.url}>
      <div className="flex min-h-0 flex-col gap-3 overflow-y-auto">
        <Table label={t`Deliveries`}>
          <TableHead>
            <tr>
              <Th>
                <Trans>Event</Trans>
              </Th>
              <Th>
                <Trans>Status</Trans>
              </Th>
              <Th align="end">
                <Trans>Attempts</Trans>
              </Th>
              <Th>
                <Trans>Last response</Trans>
              </Th>
              <Th>
                <Trans>Created</Trans>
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
              isLoading={deliveries.isPending}
              error={deliveries.error}
              isEmpty={items.length === 0}
              emptyIcon={Send}
              emptyTitle={t`No deliveries yet`}
              emptyDescription={t`Deliveries appear when a subscribed event happens.`}
            />
            {items.map((delivery) => (
              <TableRow key={delivery.id}>
                <Td>
                  <code translate="no" className="font-mono text-xs">
                    {delivery.eventAction ?? delivery.eventId}
                  </code>
                </Td>
                <Td>
                  <Badge tone={STATUS_TONE[delivery.status]} hasGlyph>
                    {labels[delivery.status]}
                  </Badge>
                </Td>
                <Td align="end">{delivery.attempts}</Td>
                <Td className="max-w-64 break-words text-xs">
                  {delivery.lastResponseCode ?? "-"}
                  {delivery.lastError && <span className="block text-muted-foreground">{delivery.lastError}</span>}
                </Td>
                <Td className="whitespace-nowrap">{formatTime(delivery.createdAt)}</Td>
                <Td align="end">
                  {canManage && delivery.status === "dead" && (
                    <Button
                      size="sm"
                      variant="outline"
                      isLoading={retry.isPending}
                      onClick={() => retry.mutate(delivery)}
                    >
                      <Trans>Send again</Trans>
                    </Button>
                  )}
                </Td>
              </TableRow>
            ))}
          </tbody>
        </Table>
        <FormError error={retry.error} />
        <LoadMore list={deliveries} />
      </div>
    </Dialog>
  );
}

export function ListenDeliveriesDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { t } = useLingui();
  const deliveries = useInfiniteQuery({ ...listenDeliveriesQuery(), enabled: open });
  const items = itemsOf(deliveries.data);
  const labels = { pending: t`Pending`, delivered: t`Delivered`, failed: t`Retrying`, dead: t`Gave up` };
  return (
    <Dialog
      open={open}
      onClose={onClose}
      size="screen"
      title={t`CLI deliveries`}
      description={t`Events forwarded to a local app by marquekey listen.`}
    >
      <div className="flex min-h-0 flex-col gap-3 overflow-y-auto">
        <Table label={t`CLI deliveries`}>
          <TableHead>
            <tr>
              <Th>
                <Trans>Event</Trans>
              </Th>
              <Th>
                <Trans>Status</Trans>
              </Th>
              <Th>
                <Trans>Local answer</Trans>
              </Th>
              <Th>
                <Trans>Created</Trans>
              </Th>
            </tr>
          </TableHead>
          <tbody>
            <TableState
              columns={4}
              isLoading={deliveries.isPending}
              error={deliveries.error}
              isEmpty={items.length === 0}
              emptyIcon={Send}
              emptyTitle={t`No CLI deliveries yet`}
              emptyDescription={t`Run marquekey listen to forward test events to your app.`}
            />
            {items.map((delivery) => (
              <TableRow key={delivery.id}>
                <Td>
                  <span className="flex items-center gap-2">
                    <Badge tone="neutral">
                      <Trans>CLI</Trans>
                    </Badge>
                    <code translate="no" className="font-mono text-xs">
                      {delivery.eventAction ?? delivery.eventId}
                    </code>
                  </span>
                </Td>
                <Td>
                  <Badge tone={STATUS_TONE[delivery.status]} hasGlyph>
                    {labels[delivery.status]}
                  </Badge>
                </Td>
                <Td className="max-w-64 break-words text-xs">
                  {delivery.lastResponseCode ?? "-"}
                  {delivery.lastError && <span className="block text-muted-foreground">{delivery.lastError}</span>}
                </Td>
                <Td className="whitespace-nowrap">{formatTime(delivery.createdAt)}</Td>
              </TableRow>
            ))}
          </tbody>
        </Table>
        <LoadMore list={deliveries} />
      </div>
    </Dialog>
  );
}
