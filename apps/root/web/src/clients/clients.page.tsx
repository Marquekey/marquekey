import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { sendJson as api } from "@marquekey/ui/api-error.ts";
import { Button } from "@marquekey/ui/button.tsx";
import { Dialog } from "@marquekey/ui/dialog.tsx";
import { Field, FormError, Input } from "@marquekey/ui/form.tsx";
import { formatDate } from "@marquekey/ui/format.ts";
import { ListCard } from "@marquekey/ui/list-card.tsx";
import { PageHeader } from "@marquekey/ui/page-header.tsx";
import { Table, TableHead, TableRow, TableState, Td, Th } from "@marquekey/ui/table.tsx";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { Handshake, Plus } from "lucide-react";
import { useId, useState } from "react";
import { type ClientDetail, type ClientSummary, clientPath, clientsQuery, SLUG_PATTERN } from "../infra/queries.ts";

export const route = "/clients";
export const label = msg`Clients`;
export const order = 4;

function NewClient({ onClose }: { onClose: () => void }) {
  const { t } = useLingui();
  const nameId = useId();
  const slugId = useId();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const create = useMutation({
    mutationFn: () => api<ClientDetail>("POST", "/v1/clients", { slug, name: name.trim(), brand: {} }),
    onSuccess: async (client) => {
      await queryClient.invalidateQueries({ queryKey: clientsQuery.queryKey });
      await navigate({ to: clientPath(client.id) });
    },
  });
  return (
    <Dialog open onClose={onClose} title={t`New client`} description={t`One client for each reseller.`}>
      <form
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          create.mutate();
        }}
      >
        <Field label={t`Name`} htmlFor={nameId} hint={t`It goes inside its certificates.`}>
          <Input
            id={nameId}
            required
            autoComplete="off"
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </Field>
        <Field
          label={t`Slug`}
          htmlFor={slugId}
          hint={t`Lowercase letters, numbers and dashes. It names the exported files.`}
        >
          <Input
            id={slugId}
            required
            pattern={SLUG_PATTERN}
            autoComplete="off"
            spellCheck={false}
            value={slug}
            onChange={(event) => setSlug(event.target.value)}
          />
        </Field>
        <FormError error={create.error} />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" onClick={onClose}>
            <Trans>Cancel</Trans>
          </Button>
          <Button type="submit" isLoading={create.isPending}>
            <Trans>Create client</Trans>
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function ClientRows({ clients }: { clients: ClientSummary[] }) {
  return clients.map((client) => (
    <TableRow key={client.id}>
      <Td>
        <Link to={clientPath(client.id)} className="font-medium text-link underline-offset-4 hover:underline">
          {client.name}
        </Link>
      </Td>
      <Td>
        <code translate="no" className="font-mono text-xs">
          {client.slug}
        </code>
      </Td>
      <Td className="tabular-nums">{client.brandVersion}</Td>
      <Td className="whitespace-nowrap">{formatDate(client.createdAt)}</Td>
    </TableRow>
  ));
}

export function Page() {
  const { t } = useLingui();
  const clients = useQuery(clientsQuery);
  const [isCreating, setIsCreating] = useState(false);
  const rows = clients.data ?? [];
  const active = rows.filter((client) => client.archivedAt === null);
  const archived = rows.filter((client) => client.archivedAt !== null);
  const newClient = (
    <Button onClick={() => setIsCreating(true)}>
      <Plus aria-hidden="true" />
      <Trans>New client</Trans>
    </Button>
  );
  const head = (
    <TableHead>
      <tr>
        <Th>{t`Name`}</Th>
        <Th>{t`Slug`}</Th>
        <Th>{t`Brand version`}</Th>
        <Th>{t`Created`}</Th>
      </tr>
    </TableHead>
  );
  return (
    <div className="flex flex-col gap-6">
      <title>{t`Clients`}</title>
      <PageHeader
        icon={Handshake}
        title={t`Clients`}
        description={t`One for each reseller: its brand history and the certificates signed for it.`}
        actions={newClient}
      />
      <ListCard title={t`Active clients`}>
        <Table label={t`Active clients`}>
          {head}
          <tbody>
            <ClientRows clients={active} />
            <TableState
              columns={4}
              isLoading={clients.isPending}
              error={clients.error}
              isEmpty={active.length === 0}
              emptyIcon={Handshake}
              emptyTitle={t`No clients yet`}
              emptyDescription={t`Add a client before signing the certificate of a reseller.`}
            />
          </tbody>
        </Table>
      </ListCard>
      {archived.length > 0 && (
        <ListCard
          title={t`Archived clients`}
          description={t`They cannot be chosen when signing. Open one to unarchive it.`}
        >
          <Table label={t`Archived clients`}>
            {head}
            <tbody>
              <ClientRows clients={archived} />
            </tbody>
          </Table>
        </ListCard>
      )}
      {isCreating && <NewClient onClose={() => setIsCreating(false)} />}
    </div>
  );
}
