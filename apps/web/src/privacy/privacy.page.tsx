import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import type { Permission } from "@marquekey/platform/roles";
import { Badge } from "@marquekey/ui/badge.tsx";
import { Button } from "@marquekey/ui/button.tsx";
import { ConfirmDialog } from "@marquekey/ui/confirm-dialog.tsx";
import { PageHeader } from "@marquekey/ui/page-header.tsx";
import { SearchInput, useDebouncedValue } from "@marquekey/ui/search-input.tsx";
import { Table, TableHead, TableRow, TableState, Td, Th } from "@marquekey/ui/table.tsx";
import { useInfiniteQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { ShieldCheck } from "lucide-react";
import { useState } from "react";
import { api } from "../infra/api.ts";
import { useCan } from "../infra/can.ts";
import { LoadMore } from "../infra/load-more.tsx";
import { itemsOf } from "../infra/paged.ts";
import type { NavEntry } from "../infra/pages.ts";
import { STORE_CUSTOMERS_KEY, type StoreCustomer, storeCustomersQuery } from "./privacy.queries.ts";

export const route = "/privacy";

export const permission: Permission = "privacy:manage";

export const nav: NavEntry = { section: "organization", label: msg`Privacy`, icon: ShieldCheck };

export function Page() {
  const { t } = useLingui();
  const canErase = useCan("privacy:manage");
  const queryClient = useQueryClient();
  const [email, setEmail] = useState("");
  const [erasing, setErasing] = useState<StoreCustomer | null>(null);
  const customers = useInfiniteQuery(storeCustomersQuery(useDebouncedValue(email.trim())));
  const items = itemsOf(customers.data);
  const erase = useMutation({
    mutationFn: (customer: StoreCustomer) => api("DELETE", `/v1/store-customers/${customer.id}`),
    onSuccess: async () => {
      setErasing(null);
      await queryClient.invalidateQueries({ queryKey: STORE_CUSTOMERS_KEY });
    },
  });
  return (
    <>
      <title>{t`Privacy`}</title>
      <PageHeader
        icon={ShieldCheck}
        title={t`Privacy`}
        description={t`Buyer accounts of your store and portal in this mode. Erase one at the buyer's written request. Orders, licenses and trials stay for accounting.`}
      />
      <SearchInput
        className="mb-4 w-full sm:w-80"
        aria-label={t`Search by email`}
        placeholder={t`Search by email`}
        autoComplete="off"
        value={email}
        onChange={(event) => setEmail(event.target.value)}
      />
      <Table label={t`Buyer accounts`}>
        <TableHead>
          <tr>
            <Th>
              <Trans>Email</Trans>
            </Th>
            <Th>
              <Trans>Name</Trans>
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
            columns={4}
            isLoading={customers.isPending}
            error={customers.error}
            isEmpty={items.length === 0}
            emptyIcon={ShieldCheck}
            emptyTitle={t`No buyer accounts`}
            emptyDescription={t`Accounts appear here when a buyer signs in to the store or the portal.`}
          />
          {items.map((customer) => (
            <TableRow key={customer.id}>
              <Td className="break-words font-medium">{customer.deletedAt ? <Trans>Erased</Trans> : customer.email}</Td>
              <Td className="break-words text-muted-foreground">{customer.name ?? "-"}</Td>
              <Td className="whitespace-nowrap text-muted-foreground">{customer.createdAt.slice(0, 10)}</Td>
              <Td align="end" className="whitespace-nowrap">
                {customer.deletedAt ? (
                  <Badge tone="neutral">
                    <Trans>Erased</Trans>
                  </Badge>
                ) : (
                  canErase && (
                    <Button variant="outline" size="sm" onClick={() => setErasing(customer)}>
                      <Trans>Erase data</Trans>
                    </Button>
                  )
                )}
              </Td>
            </TableRow>
          ))}
        </tbody>
      </Table>
      <LoadMore list={customers} />
      <ConfirmDialog
        open={erasing !== null}
        onClose={() => setErasing(null)}
        title={t`Erase this buyer account?`}
        description={t`The email and name are removed and every session is closed. The buyer can no longer sign in with this account. Orders, licenses and trials are kept.`}
        confirmLabel={t`Erase data`}
        onConfirm={() => erasing && erase.mutate(erasing)}
        isPending={erase.isPending}
        error={erase.error}
      />
    </>
  );
}
