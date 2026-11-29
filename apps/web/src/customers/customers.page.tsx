import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import type { Permission } from "@marquekey/platform/roles";
import { fieldMessageOf } from "@marquekey/ui/api-error.ts";
import { Badge } from "@marquekey/ui/badge.tsx";
import { Button } from "@marquekey/ui/button.tsx";
import { Dialog } from "@marquekey/ui/dialog.tsx";
import { Checkbox, Field, FormError, Input, Textarea } from "@marquekey/ui/form.tsx";
import { formatDate } from "@marquekey/ui/format.ts";
import { PageHeader } from "@marquekey/ui/page-header.tsx";
import { SearchInput, useDebouncedValue } from "@marquekey/ui/search-input.tsx";
import { Table, TableHead, TableRow, TableState, Td, Th } from "@marquekey/ui/table.tsx";
import { useInfiniteQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { Users } from "lucide-react";
import { useId, useState } from "react";
import { api } from "../infra/api.ts";
import { useAllows } from "../infra/can.ts";
import { LoadMore } from "../infra/load-more.tsx";
import { itemsOf } from "../infra/paged.ts";
import type { NavEntry } from "../infra/pages.ts";
import { CUSTOMERS_KEY, type CustomerDetail, customersQuery } from "./customers.queries.ts";

export const route = "/customers";

export const permission: Permission = "customers:manage";

export const nav: NavEntry = { section: "customers", label: msg`Customers`, icon: Users };

function CreateCustomerDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const canManage = useAllows("customers.create");
  const { t } = useLingui();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const ids = { name: useId(), ref: useId(), email: useId(), contact: useId(), notes: useId() };
  const [name, setName] = useState("");
  const [externalRef, setExternalRef] = useState("");
  const [email, setEmail] = useState("");
  const [notes, setNotes] = useState("");
  const create = useMutation({
    mutationFn: () =>
      api<CustomerDetail>("POST", "/v1/customers", {
        name,
        externalRef: externalRef.trim() || null,
        notes: notes.trim() || null,
        contacts: email.trim() ? [{ email: email.trim() }] : [],
      }),
    onSuccess: async (customer) => {
      await queryClient.invalidateQueries({ queryKey: CUSTOMERS_KEY });
      close();
      await navigate({ to: `/customers/${customer.id}` });
    },
  });
  const close = () => {
    setName("");
    setExternalRef("");
    setEmail("");
    setNotes("");
    create.reset();
    onClose();
  };
  return (
    <Dialog open={open} onClose={close} title={t`New customer`} description={t`Who you license your software to.`}>
      <form
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          create.mutate();
        }}
      >
        <Field label={t`Name`} htmlFor={ids.name} error={fieldMessageOf(create.error, "name")}>
          <Input
            id={ids.name}
            required
            maxLength={200}
            autoComplete="off"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </Field>
        <Field
          label={t`Contact email`}
          htmlFor={ids.email}
          hint={t`Optional. License keys can be sent here.`}
          error={fieldMessageOf(create.error, "contacts")}
        >
          <Input
            id={ids.email}
            type="email"
            maxLength={320}
            autoComplete="off"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
        </Field>
        <Field
          label={t`Your reference`}
          htmlFor={ids.ref}
          hint={t`Optional. An id from your CRM or billing.`}
          error={fieldMessageOf(create.error, "externalRef")}
        >
          <Input
            id={ids.ref}
            maxLength={200}
            autoComplete="off"
            value={externalRef}
            onChange={(e) => setExternalRef(e.target.value)}
          />
        </Field>
        <Field label={t`Notes`} htmlFor={ids.notes} error={fieldMessageOf(create.error, "notes")}>
          <Textarea id={ids.notes} maxLength={5000} value={notes} onChange={(e) => setNotes(e.target.value)} />
        </Field>
        <FormError error={create.error} />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" onClick={close}>
            <Trans>Cancel</Trans>
          </Button>
          <Button type="submit" disabled={!canManage} isLoading={create.isPending}>
            <Trans>Create customer</Trans>
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

export function Page() {
  const { t } = useLingui();
  const canManage = useAllows("customers.create");
  const [search, setSearch] = useState("");
  const [showArchived, setShowArchived] = useState(false);
  const [isCreating, setIsCreating] = useState(false);
  const customers = useInfiniteQuery(customersQuery(useDebouncedValue(search.trim()), showArchived));
  const items = itemsOf(customers.data);
  return (
    <>
      <title>{t`Customers`}</title>
      <PageHeader
        icon={Users}
        title={t`Customers`}
        description={t`The companies and people who hold your licenses.`}
        actions={
          canManage && (
            <Button onClick={() => setIsCreating(true)}>
              <Trans>New customer</Trans>
            </Button>
          )
        }
      />
      <div className="mb-4 flex flex-wrap items-center gap-4">
        <SearchInput
          className="w-full sm:max-w-sm"
          aria-label={t`Search customers`}
          placeholder={t`Search by name, reference or email`}
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
        <Checkbox
          label={t`Show archived`}
          checked={showArchived}
          onChange={(event) => setShowArchived(event.target.checked)}
        />
      </div>
      <Table label={t`Customers`}>
        <TableHead>
          <tr>
            <Th>
              <Trans>Name</Trans>
            </Th>
            <Th>
              <Trans>Reference</Trans>
            </Th>
            <Th>
              <Trans>Created</Trans>
            </Th>
          </tr>
        </TableHead>
        <tbody>
          <TableState
            columns={3}
            isLoading={customers.isPending}
            error={customers.error}
            isEmpty={items.length === 0}
            emptyIcon={Users}
            emptyTitle={search ? t`No customers match` : t`No customers yet`}
            emptyDescription={
              search ? t`Try another name, reference or email.` : t`Add a customer before issuing a license.`
            }
          />
          {items.map((customer) => (
            <TableRow key={customer.id}>
              <Td className="break-words font-medium">
                <Link to={`/customers/${customer.id}`} className="underline-offset-4 hover:underline">
                  {customer.name}
                </Link>
                {customer.archivedAt && (
                  <Badge tone="neutral" className="ml-2">
                    <Trans>Archived</Trans>
                  </Badge>
                )}
              </Td>
              <Td className="text-muted-foreground">{customer.externalRef ?? "-"}</Td>
              <Td className="whitespace-nowrap">{formatDate(customer.createdAt)}</Td>
            </TableRow>
          ))}
        </tbody>
      </Table>
      <LoadMore list={customers} />
      <CreateCustomerDialog open={isCreating} onClose={() => setIsCreating(false)} />
    </>
  );
}
