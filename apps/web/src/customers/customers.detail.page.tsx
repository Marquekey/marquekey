import { Trans, useLingui } from "@lingui/react/macro";
import type { Permission } from "@marquekey/platform/roles";
import { fieldMessageOf } from "@marquekey/ui/api-error.ts";
import { Badge } from "@marquekey/ui/badge.tsx";
import { Button } from "@marquekey/ui/button.tsx";
import { ConfirmDialog } from "@marquekey/ui/confirm-dialog.tsx";
import { Field, FormError, Input, Notice, Textarea } from "@marquekey/ui/form.tsx";
import { ListCard } from "@marquekey/ui/list-card.tsx";
import { PageHeader } from "@marquekey/ui/page-header.tsx";
import { LoadingOrError } from "@marquekey/ui/page-state.tsx";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate, useParams } from "@tanstack/react-router";
import { Users } from "lucide-react";
import { useId, useState } from "react";
import { api } from "../infra/api.ts";
import { useAllows, useOwnsRecord } from "../infra/can.ts";
import { LoadMore } from "../infra/load-more.tsx";
import { itemsOf } from "../infra/paged.ts";
import { licensesQuery, NO_FILTERS } from "../licenses/licenses.queries.ts";
import { LicensesTable } from "../licenses/licenses.table.tsx";
import { type Contact, CUSTOMERS_KEY, type CustomerDetail, customerQuery } from "./customers.queries.ts";

export const route = "/customers/$id";

export const permission: Permission = "customers:manage";

export function RemoveContactDialog({
  contact,
  remove,
  onClose,
}: {
  contact: Contact | null;
  remove: { error: unknown; isPending: boolean; mutate: (contact: Contact) => void };
  onClose: () => void;
}) {
  const { t } = useLingui();
  return (
    <ConfirmDialog
      open={contact !== null}
      onClose={onClose}
      title={t`Remove ${contact?.email ?? ""}?`}
      description={t`This contact stops receiving license keys and notices, and loses portal access.`}
      confirmLabel={t`Remove contact`}
      onConfirm={() => contact && remove.mutate(contact)}
      isPending={remove.isPending}
      error={remove.error}
    />
  );
}

function ContactsCard({ customer }: { customer: CustomerDetail }) {
  const { t } = useLingui();
  const isOwned = useOwnsRecord(customer.resellerId);
  const canManage = useAllows("contacts.create") && isOwned;
  const queryClient = useQueryClient();
  const emailId = useId();
  const nameId = useId();
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const refresh = () => queryClient.invalidateQueries({ queryKey: CUSTOMERS_KEY });
  const add = useMutation({
    mutationFn: () =>
      api("POST", `/v1/customers/${customer.id}/contacts`, {
        email: email.trim(),
        ...(name.trim() ? { name: name.trim() } : {}),
      }),
    onSuccess: async () => {
      setEmail("");
      setName("");
      await refresh();
    },
  });
  const [removing, setRemoving] = useState<Contact | null>(null);
  const remove = useMutation({
    mutationFn: (contact: Contact) => api("DELETE", `/v1/contacts/${contact.id}`),
    onSuccess: async () => {
      setRemoving(null);
      await refresh();
    },
  });
  return (
    <ListCard title={t`Contacts`} description={t`Where license keys and notices are sent.`}>
      {customer.contacts.length === 0 ? (
        <p className="text-muted-foreground text-sm">
          <Trans>No contacts yet.</Trans>
        </p>
      ) : (
        <ul className="flex flex-col divide-y rounded-lg border">
          {customer.contacts.map((contact) => (
            <li key={contact.id} className="flex flex-wrap items-center gap-2 px-3 py-2 text-sm">
              <span className="min-w-0 break-all font-medium">{contact.email}</span>
              {contact.name && <span className="text-muted-foreground">{contact.name}</span>}
              <Badge tone="neutral">{contact.portalRole === "manager" ? t`Manager` : t`Viewer`}</Badge>
              {canManage && (
                <Button className="ml-auto" size="sm" variant="ghost" onClick={() => setRemoving(contact)}>
                  <Trans>Remove</Trans>
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {canManage && (
        <form
          className="grid gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end"
          onSubmit={(event) => {
            event.preventDefault();
            add.mutate();
          }}
        >
          <Field label={t`Email`} htmlFor={emailId}>
            <Input
              id={emailId}
              type="email"
              required
              maxLength={320}
              autoComplete="off"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </Field>
          <Field label={t`Name`} htmlFor={nameId}>
            <Input
              id={nameId}
              maxLength={120}
              autoComplete="off"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </Field>
          <Button type="submit" isLoading={add.isPending}>
            <Trans>Add contact</Trans>
          </Button>
        </form>
      )}
      <FormError error={add.error} />
      <RemoveContactDialog
        contact={removing}
        remove={remove}
        onClose={() => {
          setRemoving(null);
          remove.reset();
        }}
      />
    </ListCard>
  );
}

function CustomerForm({ customer }: { customer: CustomerDetail }) {
  const { t } = useLingui();
  const isOwned = useOwnsRecord(customer.resellerId);
  const canManage = useAllows("customers.update") && isOwned;
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const ids = { name: useId(), ref: useId(), notes: useId() };
  const [name, setName] = useState(customer.name);
  const [externalRef, setExternalRef] = useState(customer.externalRef ?? "");
  const [notes, setNotes] = useState(customer.notes ?? "");
  const [isDeleting, setIsDeleting] = useState(false);
  const refresh = () => queryClient.invalidateQueries({ queryKey: CUSTOMERS_KEY });
  const save = useMutation({
    mutationFn: () =>
      api<Pick<CustomerDetail, "name" | "externalRef" | "notes">>("PATCH", `/v1/customers/${customer.id}`, {
        name,
        externalRef: externalRef.trim() || null,
        notes: notes.trim() || null,
      }),
    onSuccess: async (saved) => {
      setName(saved.name);
      setExternalRef(saved.externalRef ?? "");
      setNotes(saved.notes ?? "");
      await refresh();
    },
  });
  const archive = useMutation({
    mutationFn: () => api("POST", `/v1/customers/${customer.id}/${customer.archivedAt ? "unarchive" : "archive"}`),
    onSuccess: refresh,
  });
  const remove = useMutation({
    mutationFn: () => api("DELETE", `/v1/customers/${customer.id}`),
    onSuccess: async () => {
      await refresh();
      await navigate({ to: "/customers" });
    },
  });
  return (
    <ListCard title={t`Details`}>
      <form
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          save.mutate();
        }}
      >
        <fieldset disabled={!canManage} className="m-0 flex min-w-0 flex-col gap-4 border-0 p-0">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={t`Name`} htmlFor={ids.name} error={fieldMessageOf(save.error ?? archive.error, "name")}>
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
              label={t`Your reference`}
              htmlFor={ids.ref}
              error={fieldMessageOf(save.error ?? archive.error, "externalRef")}
            >
              <Input
                id={ids.ref}
                maxLength={200}
                autoComplete="off"
                value={externalRef}
                onChange={(e) => setExternalRef(e.target.value)}
              />
            </Field>
          </div>
          <Field label={t`Notes`} htmlFor={ids.notes} error={fieldMessageOf(save.error ?? archive.error, "notes")}>
            <Textarea id={ids.notes} maxLength={5000} value={notes} onChange={(e) => setNotes(e.target.value)} />
          </Field>
        </fieldset>
        <FormError error={save.error ?? archive.error} />
        {save.isSuccess && (
          <Notice>
            <Trans>Saved.</Trans>
          </Notice>
        )}
        {archive.isSuccess && (
          <Notice>{customer.archivedAt ? <Trans>Archived.</Trans> : <Trans>Restored.</Trans>}</Notice>
        )}
        {canManage && (
          <div className="flex flex-wrap justify-between gap-2">
            <div className="flex gap-2">
              <Button type="button" variant="outline" isLoading={archive.isPending} onClick={() => archive.mutate()}>
                {customer.archivedAt ? <Trans>Restore</Trans> : <Trans>Archive</Trans>}
              </Button>
              <Button type="button" variant="ghost" onClick={() => setIsDeleting(true)}>
                <Trans>Delete</Trans>
              </Button>
            </div>
            <Button type="submit" isLoading={save.isPending}>
              <Trans>Save changes</Trans>
            </Button>
          </div>
        )}
      </form>
      <ConfirmDialog
        open={isDeleting}
        onClose={() => setIsDeleting(false)}
        title={t`Delete ${customer.name}?`}
        description={t`A customer with licenses cannot be deleted; archive it instead. This cannot be undone.`}
        confirmLabel={t`Delete customer`}
        onConfirm={() => remove.mutate()}
        isPending={remove.isPending}
        error={remove.error}
      />
    </ListCard>
  );
}

export function Page() {
  const { t } = useLingui();
  const { id = "" } = useParams({ strict: false }) as { id?: string };
  const customer = useQuery(customerQuery(id));
  const licenses = useInfiniteQuery(licensesQuery({ ...NO_FILTERS, customerId: id }));
  if (!customer.data) {
    return <LoadingOrError error={customer.error} />;
  }
  return (
    <div className="flex flex-col gap-6">
      <title>{customer.data.name}</title>
      <PageHeader
        icon={Users}
        title={customer.data.name}
        description={
          <Link to="/customers" className="underline-offset-4 hover:underline">
            {t`All customers`}
          </Link>
        }
      />
      <CustomerForm key={customer.data.id} customer={customer.data} />
      <ContactsCard customer={customer.data} />
      <ListCard title={t`Licenses`}>
        <LicensesTable
          items={itemsOf(licenses.data)}
          isLoading={licenses.isPending}
          error={licenses.error}
          showCustomer={false}
          emptyTitle={t`No licenses yet`}
          emptyDescription={t`Issue a license from the Licenses page.`}
        />
        <LoadMore list={licenses} />
      </ListCard>
    </div>
  );
}
