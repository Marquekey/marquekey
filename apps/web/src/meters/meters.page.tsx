import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import type { Permission } from "@marquekey/platform/roles";
import { Badge } from "@marquekey/ui/badge.tsx";
import { Button } from "@marquekey/ui/button.tsx";
import { EmptyState } from "@marquekey/ui/empty-state.tsx";
import { formatNumber } from "@marquekey/ui/format.ts";
import { PageHeader } from "@marquekey/ui/page-header.tsx";
import { LoadingOrError } from "@marquekey/ui/page-state.tsx";
import { type RowAction, RowActions } from "@marquekey/ui/row-actions.tsx";
import { Table, TableHead, TableRow, TableState, Td, Th } from "@marquekey/ui/table.tsx";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { Archive, Gauge, Package, Pencil } from "lucide-react";
import { useState } from "react";
import { useCan } from "../infra/can.ts";
import { LoadMore } from "../infra/load-more.tsx";
import { useMode } from "../infra/mode.ts";
import { itemsOf } from "../infra/paged.ts";
import type { NavEntry } from "../infra/pages.ts";
import { useProductScope } from "../infra/product-scope.ts";
import { storeSettingsQuery } from "../sales/sales.queries.ts";
import { ArchiveMeterDialog, MeterDialog, priceText } from "./meters.dialogs.tsx";
import { type Meter, metersQuery } from "./meters.queries.ts";

export const route = "/products/meters";

export const permission: Permission = "products:manage";

export const nav: NavEntry = { section: "products", label: msg`Meters`, icon: Gauge };

function StatusBadge({ meter }: { meter: Meter }) {
  const { t } = useLingui();
  if (meter.status === "archived") {
    return <Badge tone="neutral">{t`Archived`}</Badge>;
  }
  if (meter.status === "archiving") {
    return (
      <Badge tone="warning" hasGlyph>
        {t`Closing`}
      </Badge>
    );
  }
  return (
    <Badge tone="success" hasGlyph>
      {t`Active`}
    </Badge>
  );
}

function MeterRow({
  meter,
  currency,
  onEdit,
  onArchive,
}: {
  meter: Meter;
  currency: string;
  onEdit: () => void;
  onArchive: () => void;
}) {
  const { t, i18n } = useLingui();
  const canManage = useCan("products:manage");
  const price = priceText(meter.unitAmount, currency, i18n.locale);
  const name = meter.labels[i18n.locale as "en" | "es" | "pt-BR"] ?? meter.labels.en ?? meter.key;
  const actions: RowAction[] =
    canManage && meter.status === "active"
      ? [
          { label: t`Edit`, icon: Pencil, onSelect: onEdit },
          { label: t`Archive`, icon: Archive, isDestructive: true, onSelect: onArchive },
        ]
      : [];
  return (
    <TableRow>
      <Td className="break-words font-medium">
        {name}
        <code translate="no" className="ml-2 font-mono text-muted-foreground text-xs">
          {meter.key}
        </code>
        {meter.status === "active" && meter.plansLimiting === 0 && (
          <Badge tone="warning" className="ml-2">
            {t`No plan limits it`}
          </Badge>
        )}
      </Td>
      <Td className="tabular-nums">{meter.includedDefault === null ? "-" : formatNumber(meter.includedDefault)}</Td>
      <Td>
        {meter.unitAmount === null ? (
          <span className="text-muted-foreground">{t`Measure only`}</span>
        ) : (
          <span className="tabular-nums">{t`${price} per unit and month`}</span>
        )}
      </Td>
      <Td className="text-muted-foreground text-xs tabular-nums">
        {meter.minQuantity > 0 || meter.maxQuantity !== null
          ? `${formatNumber(meter.minQuantity)} - ${meter.maxQuantity === null ? "∞" : formatNumber(meter.maxQuantity)}`
          : "-"}
      </Td>
      <Td>
        <StatusBadge meter={meter} />
      </Td>
      <Td align="end">{actions.length > 0 && <RowActions label={t`Actions for ${name}`} actions={actions} />}</Td>
    </TableRow>
  );
}

export function MetersBody({ productId }: { productId: string }) {
  const { t } = useLingui();
  const [mode] = useMode();
  const canManage = useCan("products:manage");
  const meters = useInfiniteQuery(metersQuery(mode, productId));
  const settings = useQuery(storeSettingsQuery(productId));
  const items = itemsOf(meters.data);
  const [editing, setEditing] = useState<Meter | null | undefined>(undefined);
  const [archiving, setArchiving] = useState<Meter | null>(null);
  if (!settings.data) {
    return <LoadingOrError error={settings.error} />;
  }
  const currency = settings.data.currency;
  return (
    <>
      <div className="mb-4 flex justify-end">
        {canManage && (
          <Button onClick={() => setEditing(null)}>
            <Trans>New meter</Trans>
          </Button>
        )}
      </div>
      <Table label={t`Meters`}>
        <TableHead>
          <tr>
            <Th>
              <Trans>Meter</Trans>
            </Th>
            <Th>
              <Trans>Included</Trans>
            </Th>
            <Th>
              <Trans>Price</Trans>
            </Th>
            <Th>
              <Trans>Quantity range</Trans>
            </Th>
            <Th>
              <Trans>Status</Trans>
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
            isLoading={meters.isPending}
            error={meters.error}
            isEmpty={items.length === 0}
            emptyIcon={Gauge}
            emptyTitle={t`No meters in this mode`}
            emptyDescription={t`Create a meter for a counter your app reports to follow its usage, and price it to charge for the excess.`}
          />
          {items.map((meter) => (
            <MeterRow
              key={meter.id}
              meter={meter}
              currency={currency}
              onEdit={() => setEditing(meter)}
              onArchive={() => setArchiving(meter)}
            />
          ))}
        </tbody>
      </Table>
      <LoadMore list={meters} />
      <MeterDialog
        productId={productId}
        currency={currency}
        meter={editing ?? null}
        open={editing !== undefined}
        existingKeys={items.filter((meter) => meter.status !== "archived").map((meter) => meter.key)}
        onClose={() => setEditing(undefined)}
      />
      <ArchiveMeterDialog meter={archiving} onClose={() => setArchiving(null)} />
    </>
  );
}

export function Page() {
  const { t } = useLingui();
  const productId = useProductScope();
  return (
    <>
      <title>{t`Meters`}</title>
      <PageHeader
        icon={Gauge}
        title={t`Meters`}
        description={t`The counters your app reports, measured per license. Give one a price to charge for the units above what the plan includes.`}
      />
      {productId === null ? (
        <EmptyState
          icon={Package}
          title={t`Choose a product`}
          description={t`Meters are per product. Pick one in the product selector above.`}
        />
      ) : (
        <MetersBody productId={productId} />
      )}
    </>
  );
}
