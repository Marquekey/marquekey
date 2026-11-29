import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { Badge } from "@marquekey/ui/badge.tsx";
import { Button } from "@marquekey/ui/button.tsx";
import { formatNumber } from "@marquekey/ui/format.ts";
import { PageHeader } from "@marquekey/ui/page-header.tsx";
import { SearchInput, useDebouncedValue } from "@marquekey/ui/search-input.tsx";
import { Table, TableHead, TableRow, TableState, Td, Th } from "@marquekey/ui/table.tsx";
import { useInfiniteQuery } from "@tanstack/react-query";
import { Building2 } from "lucide-react";
import { useState } from "react";
import { LoadMore } from "../infra/load-more.tsx";
import { itemsOf } from "../infra/paged.ts";
import type { NavEntry } from "../infra/pages.ts";
import { useMe } from "../infra/session.ts";
import { VendorSheet } from "./operator.vendor-detail.tsx";
import { type VendorSummary, vendorsQuery } from "./operator.vendors.queries.ts";

export const route = "/organization/vendors";

export const nav: NavEntry = {
  section: "organization",
  label: msg`Vendors`,
  icon: Building2,
  isOperatorOnly: true,
  isCloudOnly: true,
};

const TONES: Record<string, "success" | "warning" | "destructive"> = {
  active: "success",
  read_only: "warning",
  moving: "warning",
};

function StatusBadge({ vendor }: { vendor: VendorSummary }) {
  const { t } = useLingui();
  const labels: Record<string, string> = {
    active: t`Active`,
    read_only: t`Read-only`,
    restricted: t`Restricted`,
    suspended: t`Suspended`,
    moving: t`Moving`,
    deleting: t`Deleting`,
    deleted: t`Deleted`,
  };
  const tone = TONES[vendor.status] ?? "destructive";
  return (
    <Badge tone={tone} hasGlyph>
      {labels[vendor.status] ?? vendor.status}
    </Badge>
  );
}

export function Page() {
  const { t } = useLingui();
  const me = useMe();
  const [search, setSearch] = useState("");
  const [openId, setOpenId] = useState<string | null>(null);
  const settled = useDebouncedValue(search.trim());
  const vendors = useInfiniteQuery({ ...vendorsQuery(settled), enabled: me.user.isInstanceOperator });
  const items = itemsOf(vendors.data);
  if (!me.user.isInstanceOperator) {
    return (
      <div className="flex flex-col gap-6">
        <title>{t`Vendors`}</title>
        <PageHeader
          icon={Building2}
          title={t`Vendors`}
          description={t`Only the operator of the instance opens this page.`}
        />
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-6">
      <title>{t`Vendors`}</title>
      <PageHeader
        icon={Building2}
        title={t`Vendors`}
        description={t`Every account of this cloud with its plan, usage and subscription. Open one to act on it.`}
      />
      <SearchInput
        className="max-w-sm"
        aria-label={t`Search vendors`}
        placeholder={t`Search by name or slug`}
        autoComplete="off"
        value={search}
        onChange={(event) => setSearch(event.target.value)}
      />
      <Table label={t`Vendors`}>
        <TableHead>
          <tr>
            <Th>
              <Trans>Vendor</Trans>
            </Th>
            <Th>
              <Trans>Plan</Trans>
            </Th>
            <Th align="end">
              <Trans>Active licenses</Trans>
            </Th>
            <Th>
              <Trans>State</Trans>
            </Th>
            <Th>
              <Trans>Subscription</Trans>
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
            isLoading={vendors.isPending}
            error={vendors.error}
            isEmpty={items.length === 0}
            emptyIcon={Building2}
            emptyTitle={t`No vendors found`}
          />
          {items.map((vendor) => (
            <TableRow key={vendor.id}>
              <Td className="min-w-0">
                <p className="break-words font-medium">{vendor.name}</p>
                <p className="text-muted-foreground text-xs" translate="no">
                  {vendor.slug}
                </p>
              </Td>
              <Td translate="no">{vendor.plan?.name ?? "-"}</Td>
              <Td align="end" className="tabular-nums">
                {formatNumber(vendor.activeLicenses)}
              </Td>
              <Td>
                <StatusBadge vendor={vendor} />
              </Td>
              <Td>
                {vendor.subscription ? (
                  <a
                    className="text-sm underline underline-offset-2"
                    href={vendor.subscription.customerUrl}
                    target="_blank"
                    rel="noreferrer noopener"
                  >
                    <Trans>Open in Stripe</Trans>
                  </a>
                ) : (
                  <span className="text-muted-foreground text-sm">
                    <Trans>No payments</Trans>
                  </span>
                )}
              </Td>
              <Td align="end">
                <Button variant="outline" size="sm" onClick={() => setOpenId(vendor.id)}>
                  <Trans>Open</Trans>
                  <span className="sr-only"> {vendor.name}</span>
                </Button>
              </Td>
            </TableRow>
          ))}
        </tbody>
      </Table>
      <LoadMore list={vendors} />
      <VendorSheet vendorId={openId} onClose={() => setOpenId(null)} />
    </div>
  );
}
