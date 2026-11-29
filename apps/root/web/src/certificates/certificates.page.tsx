import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { sendJson as api } from "@marquekey/ui/api-error.ts";
import { Badge } from "@marquekey/ui/badge.tsx";
import { buttonVariants } from "@marquekey/ui/button.tsx";
import { ConfirmDialog } from "@marquekey/ui/confirm-dialog.tsx";
import { FormError } from "@marquekey/ui/form.tsx";
import { formatDate } from "@marquekey/ui/format.ts";
import { ListCard } from "@marquekey/ui/list-card.tsx";
import { PageHeader } from "@marquekey/ui/page-header.tsx";
import { Select } from "@marquekey/ui/select.tsx";
import { Table, TableHead, TableRow, TableState, Td, Th } from "@marquekey/ui/table.tsx";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Download, FileBadge } from "lucide-react";
import { useState } from "react";
import {
  CERTIFICATES_SHOWN,
  type Certificate,
  type ClientSummary,
  certificateFileUrl,
  certificatesQuery,
  clientsQuery,
} from "../infra/queries.ts";

export const route = "/certificates";
export const label = msg`Certificates`;
export const order = 3;

const RESELLER_ONLY = "report.sign";

const isResellerCertificate = (certificate: Certificate) =>
  certificate.clientId !== null && certificate.cap.includes(RESELLER_ONLY);

function ClientCell({
  certificate,
  clients,
  onChange,
}: {
  certificate: Certificate;
  clients: ClientSummary[];
  onChange: (clientId: string) => void;
}) {
  const { t } = useLingui();
  const [target, setTarget] = useState<ClientSummary | null>(null);
  if (!isResellerCertificate(certificate)) {
    return (
      <span className="text-muted-foreground">
        <Trans>Your own issuer</Trans>
      </span>
    );
  }
  const choices = clients.filter((client) => client.archivedAt === null || client.id === certificate.clientId);
  return (
    <>
      <Select
        aria-label={t`Client of ${certificate.sub}`}
        value={certificate.clientId ?? ""}
        onChange={(event) => setTarget(choices.find((client) => client.id === event.target.value) ?? null)}
      >
        {choices.map((client) => (
          <option key={client.id} value={client.id}>
            {client.name}
          </option>
        ))}
      </Select>
      <ConfirmDialog
        open={target !== null}
        onClose={() => setTarget(null)}
        title={t`Move ${certificate.sub} to ${target?.name ?? ""}?`}
        description={t`Every certificate of this issuer moves with it, and its next renewal is signed for that client.`}
        confirmLabel={t`Move certificate`}
        onConfirm={() => {
          if (target) {
            onChange(target.id);
          }
        }}
      />
    </>
  );
}

export function Page() {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const certificates = useQuery(certificatesQuery);
  const clients = useQuery(clientsQuery);
  const assign = useMutation({
    mutationFn: ({ id, clientId }: { id: string; clientId: string }) =>
      api("PUT", `/v1/certificates/${id}/client`, { clientId }),
    onSettled: () => queryClient.invalidateQueries(),
  });
  const rows = certificates.data ?? [];
  return (
    <div className="flex flex-col gap-6">
      <title>{t`Certificates`}</title>
      <PageHeader
        icon={FileBadge}
        title={t`Certificates`}
        description={t`The last ${CERTIFICATES_SHOWN} issuer certificates signed here, newest first. Download one to upload it to the server, or correct the client of a reseller.`}
      />
      <ListCard title={t`Signed certificates`}>
        <FormError error={assign.error ?? clients.error} />
        <Table label={t`Signed certificates`}>
          <TableHead>
            <tr>
              <Th>{t`Issuer`}</Th>
              <Th>{t`Product`}</Th>
              <Th>{t`Client`}</Th>
              <Th>{t`Expires`}</Th>
              <Th align="end">{t`File`}</Th>
            </tr>
          </TableHead>
          <tbody>
            {rows.map((certificate) => (
              <TableRow key={certificate.id}>
                <Td>
                  <div className="flex flex-col gap-0.5">
                    {certificate.name && <span>{certificate.name}</span>}
                    <code translate="no" className="break-all font-mono text-muted-foreground text-xs">
                      {certificate.sub}
                    </code>
                  </div>
                </Td>
                <Td>
                  <div className="flex flex-wrap items-center gap-2">
                    <code translate="no" className="break-all font-mono text-xs">
                      {certificate.productId}
                    </code>
                    <Badge tone={certificate.mode === "live" ? "success" : "warning"}>
                      {certificate.mode === "live" ? <Trans>Live</Trans> : <Trans>Test</Trans>}
                    </Badge>
                  </div>
                </Td>
                <Td className="min-w-48">
                  <ClientCell
                    certificate={certificate}
                    clients={clients.data ?? []}
                    onChange={(clientId) => assign.mutate({ id: certificate.id, clientId })}
                  />
                </Td>
                <Td className="whitespace-nowrap">{formatDate(certificate.exp)}</Td>
                <Td align="end">
                  <a
                    href={certificateFileUrl(certificate.id)}
                    download
                    aria-label={t`Download the certificate of ${certificate.sub}`}
                    className={buttonVariants({ variant: "ghost", size: "icon-md" })}
                  >
                    <Download aria-hidden="true" />
                  </a>
                </Td>
              </TableRow>
            ))}
            <TableState
              columns={5}
              isLoading={certificates.isPending}
              error={certificates.error}
              isEmpty={rows.length === 0}
              emptyIcon={FileBadge}
              emptyTitle={t`No certificates yet`}
              emptyDescription={t`Certificates you sign appear here.`}
            />
          </tbody>
        </Table>
      </ListCard>
    </div>
  );
}
