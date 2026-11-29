import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import type { Permission } from "@marquekey/platform/roles";
import { Badge } from "@marquekey/ui/badge.tsx";
import { Button } from "@marquekey/ui/button.tsx";
import { ConfirmDialog } from "@marquekey/ui/confirm-dialog.tsx";
import { FormError } from "@marquekey/ui/form.tsx";
import { formatDate } from "@marquekey/ui/format.ts";
import { PageHeader } from "@marquekey/ui/page-header.tsx";
import { Select } from "@marquekey/ui/select.tsx";
import { Table, TableHead, TableRow, TableState, Td, Th } from "@marquekey/ui/table.tsx";
import { useInfiniteQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { MessageSquareText } from "lucide-react";
import { useState } from "react";
import { api } from "../infra/api.ts";
import { useCanOn } from "../infra/can.ts";
import { LoadMore } from "../infra/load-more.tsx";
import { itemsOf } from "../infra/paged.ts";
import type { NavEntry } from "../infra/pages.ts";
import { useProductScope } from "../infra/product-scope.ts";
import {
  SALES_CONTACT_STATUSES,
  SALES_CONTACTS_KEY,
  type SalesContact,
  type SalesContactStatus,
  salesContactsQuery,
} from "./sales-contacts.queries.ts";

export const route = "/sales/contacts";

export const permission: Permission = "sales_contacts:manage";

export const nav: NavEntry = { section: "sales", label: msg`Contact sales`, icon: MessageSquareText };

export function Page() {
  const { t } = useLingui();
  const productId = useProductScope();
  const canManageOn = useCanOn();
  const queryClient = useQueryClient();
  const [status, setStatus] = useState<SalesContactStatus | "">("");
  const [erasing, setErasing] = useState<SalesContact | null>(null);
  const contacts = useInfiniteQuery(salesContactsQuery(productId, status));
  const items = itemsOf(contacts.data);
  const labels: Record<SalesContactStatus, string> = { new: t`New`, handled: t`Handled` };
  const mark = useMutation({
    mutationFn: (input: { contact: SalesContact; status: SalesContactStatus }) =>
      api<SalesContact>("PATCH", `/v1/sales-contacts/${input.contact.id}`, { status: input.status }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: SALES_CONTACTS_KEY }),
  });
  const erase = useMutation({
    mutationFn: (contact: SalesContact) => api("DELETE", `/v1/sales-contacts/${contact.id}`),
    onSuccess: async () => {
      setErasing(null);
      await queryClient.invalidateQueries({ queryKey: SALES_CONTACTS_KEY });
    },
  });
  return (
    <>
      <title>{t`Contact sales`}</title>
      <PageHeader
        icon={MessageSquareText}
        title={t`Contact sales`}
        description={t`Requests sent from the store, the portal and your own site. Reply to the email and mark each one as handled.`}
      />
      <div className="mb-4 w-full sm:w-48">
        <Select
          aria-label={t`Status`}
          value={status}
          onChange={(event) => setStatus(event.target.value as SalesContactStatus | "")}
        >
          <option value="">{t`Any status`}</option>
          {SALES_CONTACT_STATUSES.map((key) => (
            <option key={key} value={key}>
              {labels[key]}
            </option>
          ))}
        </Select>
      </div>
      <FormError error={mark.error} />
      <Table label={t`Contact sales requests`}>
        <TableHead>
          <tr>
            <Th>
              <Trans>Date</Trans>
            </Th>
            <Th>
              <Trans>From</Trans>
            </Th>
            <Th>
              <Trans>Message</Trans>
            </Th>
            <Th>
              <Trans>Plan</Trans>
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
            isLoading={contacts.isPending}
            error={contacts.error}
            isEmpty={items.length === 0}
            emptyIcon={MessageSquareText}
            emptyTitle={t`No requests yet`}
            emptyDescription={t`A request appears here when someone uses the Contact sales form.`}
          />
          {items.map((contact) => (
            <TableRow key={contact.id}>
              <Td className="whitespace-nowrap">{formatDate(contact.createdAt)}</Td>
              <Td className="break-words">
                {contact.anonymizedAt ? (
                  <span className="text-muted-foreground">
                    <Trans>Erased at the author's request</Trans>
                  </span>
                ) : (
                  <>
                    <span className="block font-medium">{contact.name}</span>
                    <a
                      href={`mailto:${contact.email}`}
                      className="text-muted-foreground text-xs underline-offset-4 hover:underline"
                    >
                      {contact.email}
                    </a>
                    {contact.company && <span className="block text-muted-foreground text-xs">{contact.company}</span>}
                  </>
                )}
              </Td>
              <Td className="max-w-80 whitespace-pre-wrap break-words text-muted-foreground">
                {contact.message ?? "-"}
              </Td>
              <Td className="whitespace-nowrap text-muted-foreground">{contact.planHint ?? "-"}</Td>
              <Td>
                <Badge tone={contact.status === "new" ? "warning" : "success"} hasGlyph>
                  {labels[contact.status]}
                </Badge>
              </Td>
              <Td align="end" className="whitespace-nowrap">
                <div className="flex justify-end gap-2">
                  {canManageOn("sales_contacts:manage", contact.productId) && !contact.anonymizedAt && (
                    <Button
                      variant="outline"
                      size="sm"
                      isLoading={mark.isPending && mark.variables?.contact.id === contact.id}
                      onClick={() => mark.mutate({ contact, status: contact.status === "new" ? "handled" : "new" })}
                    >
                      {contact.status === "new" ? <Trans>Mark as handled</Trans> : <Trans>Mark as new</Trans>}
                    </Button>
                  )}
                  {canManageOn("privacy:manage", contact.productId) && !contact.anonymizedAt && (
                    <Button variant="outline" size="sm" onClick={() => setErasing(contact)}>
                      <Trans>Erase data</Trans>
                    </Button>
                  )}
                </div>
              </Td>
            </TableRow>
          ))}
        </tbody>
      </Table>
      <LoadMore list={contacts} />
      <ConfirmDialog
        open={erasing !== null}
        onClose={() => setErasing(null)}
        title={t`Erase this person's data?`}
        description={t`The name, email, company and message are removed for good. The request stays in the count as an anonymous row.`}
        confirmLabel={t`Erase data`}
        onConfirm={() => erasing && erase.mutate(erasing)}
        isPending={erase.isPending}
        error={erase.error}
      />
    </>
  );
}
