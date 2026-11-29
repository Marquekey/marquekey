import { Trans, useLingui } from "@lingui/react/macro";
import { Badge } from "@marquekey/ui/badge.tsx";
import { Checkbox } from "@marquekey/ui/form.tsx";
import { formatDateOrNever } from "@marquekey/ui/format.ts";
import { Table, TableHead, TableRow, TableState, Td, Th } from "@marquekey/ui/table.tsx";
import { Link } from "@tanstack/react-router";
import { KeyRound } from "lucide-react";
import { useOwnership } from "../infra/can.ts";
import { STATUS_TONE, useStatusLabels } from "./licenses.labels.ts";
import { CustomerName, useNames } from "./licenses.names.tsx";
import type { License } from "./licenses.queries.ts";

export interface Selection {
  ids: ReadonlySet<string>;
  toggle: (id: string, checked: boolean) => void;
  toggleAll: (checked: boolean) => void;
}

export function LicensesTable({
  items,
  isLoading,
  error,
  emptyTitle,
  emptyDescription,
  selection,
  showCustomer = true,
}: {
  items: License[];
  isLoading: boolean;
  error: unknown;
  emptyTitle: string;
  emptyDescription: string;
  selection?: Selection;
  showCustomer?: boolean;
}) {
  const { t } = useLingui();
  const names = useNames();
  const statusLabels = useStatusLabels();
  const owns = useOwnership();
  const selectable = items.filter((license) => owns(license.resellerId));
  const allSelected = selectable.length > 0 && selectable.every((license) => selection?.ids.has(license.id));
  const columns = 6 + (selection ? 1 : 0) - (showCustomer ? 0 : 1);
  return (
    <Table label={t`Licenses`}>
      <TableHead>
        <tr>
          {selection && (
            <Th className="w-10">
              <Checkbox
                label={<span className="sr-only">{t`Select all loaded licenses`}</span>}
                checked={allSelected}
                disabled={selectable.length === 0}
                onChange={(event) => selection.toggleAll(event.target.checked)}
              />
            </Th>
          )}
          <Th>
            <Trans>Key</Trans>
          </Th>
          {showCustomer && (
            <Th>
              <Trans>Customer</Trans>
            </Th>
          )}
          <Th>
            <Trans>Plan</Trans>
          </Th>
          <Th>
            <Trans>Status</Trans>
          </Th>
          <Th>
            <Trans>Ends</Trans>
          </Th>
          <Th>
            <Trans>Usage</Trans>
          </Th>
        </tr>
      </TableHead>
      <tbody>
        <TableState
          columns={columns}
          isLoading={isLoading}
          error={error}
          isEmpty={items.length === 0}
          emptyIcon={KeyRound}
          emptyTitle={emptyTitle}
          emptyDescription={emptyDescription}
        />
        {items.map((license) => (
          <TableRow key={license.id}>
            {selection && (
              <Td>
                {owns(license.resellerId) && (
                  <Checkbox
                    label={<span className="sr-only">{t`Select license ${license.keyPrefix ?? license.id}`}</span>}
                    checked={selection.ids.has(license.id)}
                    onChange={(event) => selection.toggle(license.id, event.target.checked)}
                  />
                )}
              </Td>
            )}
            <Td>
              <Link to={`/licenses/${license.id}`} className="font-mono text-xs underline-offset-4 hover:underline">
                <span translate="no">{license.keyPrefix ? `${license.keyPrefix}…` : license.id}</span>
              </Link>
            </Td>
            {showCustomer && (
              <Td className="break-words">
                <Link to={`/customers/${license.customerId}`} className="underline-offset-4 hover:underline">
                  <CustomerName id={license.customerId} />
                </Link>
              </Td>
            )}
            <Td>{names.plan(license.planId)}</Td>
            <Td>
              <Badge tone={STATUS_TONE[license.status]} hasGlyph>
                {statusLabels[license.status]}
              </Badge>
            </Td>
            <Td className="whitespace-nowrap">
              {license.term === "perpetual" ? t`Perpetual` : formatDateOrNever(license.contractEndsAt)}
            </Td>
            <Td>
              {license.overLimit && license.overLimit.length > 0 ? (
                <Badge tone="warning" hasGlyph>
                  <Trans>Over limit</Trans>
                </Badge>
              ) : (
                <span className="text-muted-foreground">-</span>
              )}
            </Td>
          </TableRow>
        ))}
      </tbody>
    </Table>
  );
}
