import { Trans, useLingui } from "@lingui/react/macro";
import { Badge } from "@marquekey/ui/badge.tsx";
import { Button } from "@marquekey/ui/button.tsx";
import { cn } from "@marquekey/ui/class-names.ts";
import { ConfirmDialog } from "@marquekey/ui/confirm-dialog.tsx";
import { formatDateTime } from "@marquekey/ui/format.ts";
import { LoadingOrError } from "@marquekey/ui/page-state.tsx";
import { Table, TableHead, TableRow, TableState, Td, Th } from "@marquekey/ui/table.tsx";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Timer } from "lucide-react";
import { useState } from "react";
import { api } from "../../infra/api.ts";
import { useCan, useOwnsRecord } from "../../infra/can.ts";
import { useAllItems } from "../../infra/paged.ts";
import { LEASES_KEY, type Lease, type LeaseStatus, leasesQuery, poolOf, seatStrip } from "./floating.queries.ts";

const STATUS_TONE: Record<LeaseStatus, "success" | "neutral"> = {
  live: "success",
  released: "neutral",
  expired: "neutral",
};

const SEAT_STYLE = {
  taken: "bg-primary",
  borrowed: "bg-warning",
  free: "border border-border bg-transparent",
} as const;

function PoolSummary({ leases, size }: { leases: readonly Lease[]; size: number }) {
  const { t } = useLingui();
  const pool = poolOf(leases, size);
  const seats = seatStrip(pool, size);
  return (
    <section aria-label={t`Pool`} className="flex flex-col gap-2">
      <p className="text-sm">
        <span className="font-medium text-2xl tabular-nums">{pool.taken}</span>{" "}
        <Trans>of {size} concurrent instances in use</Trans>
        {pool.borrowed > 0 && (
          <span className="text-muted-foreground">
            {" "}
            <Trans>({pool.borrowed} borrowed)</Trans>
          </span>
        )}
      </p>
      {seats.length > 0 && (
        <div aria-hidden="true" className="flex flex-wrap gap-1">
          {seats.map(({ place, state }) => (
            <span key={place} className={cn("h-3 w-5 rounded-sm", SEAT_STYLE[state])} />
          ))}
        </div>
      )}
      {pool.isOver && (
        <p className="text-muted-foreground text-sm">
          <Trans>The pool was reduced. Instances over it stop renewing and leave when their lease ends.</Trans>
        </p>
      )}
    </section>
  );
}

export function LicenseLeases({
  licenseId,
  productId,
  resellerId,
  size,
}: {
  licenseId: string;
  productId: string;
  resellerId: string | null;
  size: number;
}) {
  const { t } = useLingui();
  const isOwned = useOwnsRecord(resellerId);
  const canOperate = useCan("licenses:operate", "write", "mode", productId) && isOwned;
  const queryClient = useQueryClient();
  const leases = useAllItems(leasesQuery(licenseId));
  const [pending, setPending] = useState<Lease | null>(null);
  const { items } = leases;
  const statusLabels: Record<LeaseStatus, string> = { live: t`Live`, released: t`Released`, expired: t`Expired` };
  const cut = useMutation({
    mutationFn: (lease: Lease) => api("POST", `/v1/floating/leases/${lease.id}/revoke`),
    onSuccess: async () => {
      setPending(null);
      await queryClient.invalidateQueries({ queryKey: LEASES_KEY });
    },
  });
  return (
    <>
      {leases.complete ? <PoolSummary leases={items} size={size} /> : <LoadingOrError error={leases.error} />}
      <Table label={t`Leases`}>
        <TableHead>
          <tr>
            <Th>
              <Trans>Instance</Trans>
            </Th>
            <Th>
              <Trans>Type</Trans>
            </Th>
            <Th>
              <Trans>Status</Trans>
            </Th>
            <Th>
              <Trans>Taken</Trans>
            </Th>
            <Th>
              <Trans>Ends</Trans>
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
            isLoading={!leases.complete && !leases.isError}
            error={leases.error}
            isEmpty={items.length === 0}
            emptyIcon={Timer}
            emptyTitle={t`No leases yet`}
            emptyDescription={t`A lease appears when an instance of this license starts.`}
          />
          {items.map((lease) => (
            <TableRow key={lease.id}>
              <Td className="break-words">
                <span className="font-medium">{lease.hostname ?? t`Unnamed instance`}</span>
                <code translate="no" className="block font-mono text-muted-foreground text-xs">
                  {lease.activationId}
                </code>
              </Td>
              <Td>{lease.kind === "borrow" ? t`Borrow` : t`Lease`}</Td>
              <Td>
                <Badge tone={STATUS_TONE[lease.status]} hasGlyph>
                  {statusLabels[lease.status]}
                </Badge>
              </Td>
              <Td className="whitespace-nowrap">{formatDateTime(lease.grantedAt)}</Td>
              <Td className="whitespace-nowrap">{formatDateTime(lease.releasedAt ?? lease.expiresAt)}</Td>
              <Td align="end" className="whitespace-nowrap">
                {canOperate && lease.status === "live" && (
                  <Button size="sm" variant="ghost" onClick={() => setPending(lease)}>
                    <Trans>Cut lease</Trans>
                  </Button>
                )}
              </Td>
            </TableRow>
          ))}
        </tbody>
      </Table>
      <ConfirmDialog
        open={pending !== null}
        onClose={() => {
          setPending(null);
          cut.reset();
        }}
        title={t`Cut this lease?`}
        description={
          pending?.kind === "borrow"
            ? t`The place frees up now. A borrowed document stays valid on that machine until it ends.`
            : t`The place frees up now. The instance can no longer renew and stops when its document ends.`
        }
        confirmLabel={t`Cut lease`}
        onConfirm={() => pending && cut.mutate(pending)}
        isPending={cut.isPending}
        error={cut.error}
      />
    </>
  );
}
