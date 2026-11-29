import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { sendJson as api } from "@marquekey/ui/api-error.ts";
import { Badge } from "@marquekey/ui/badge.tsx";
import { CopyField } from "@marquekey/ui/copy-button.tsx";
import { Dropzone } from "@marquekey/ui/dropzone.tsx";
import { FormError, Notice } from "@marquekey/ui/form.tsx";
import { formatDate, formatDateTime } from "@marquekey/ui/format.ts";
import { ListCard } from "@marquekey/ui/list-card.tsx";
import { PageHeader } from "@marquekey/ui/page-header.tsx";
import { Table, TableHead, TableRow, TableState, Td, Th } from "@marquekey/ui/table.tsx";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { FileKey, KeyRound, ScrollText } from "lucide-react";
import { useId } from "react";
import { type RootKey, rootKeysQuery, SIGNATURES_SHOWN, type Signature, signaturesQuery } from "../infra/queries.ts";

export const route = "/";
export const label = msg`Roots`;
export const order = 1;

function SignedDocument({ typ }: { typ: Signature["typ"] }) {
  if (typ === "issuer+jwt") {
    return <Trans>Issuer certificate</Trans>;
  }
  if (typ === "brand+jwt") {
    return <Trans>Brand</Trans>;
  }
  return <Trans>Revocation list</Trans>;
}

function RootItem({ root }: { root: RootKey }) {
  const { t } = useLingui();
  return (
    <li className="flex flex-col gap-2 rounded-lg border p-4">
      <div className="flex flex-wrap items-center gap-2">
        <code translate="no" className="break-all font-mono text-sm">
          {root.productId}
        </code>
        <Badge tone={root.mode === "live" ? "success" : "warning"}>
          {root.mode === "live" ? <Trans>Live</Trans> : <Trans>Test</Trans>}
        </Badge>
      </div>
      <CopyField value={root.publicKey} label={t`Copy the public key`} />
      <p className="text-muted-foreground text-xs">
        <Trans>
          Imported {formatDate(root.createdAt)}. {root.subs.length} issuers certified, {root.revoked.length} revoked.
        </Trans>
      </p>
    </li>
  );
}

function ImportRoot() {
  const { t } = useLingui();
  const inputId = useId();
  const queryClient = useQueryClient();
  const importFile = useMutation({
    mutationFn: async (file: File) => {
      const parsed: unknown = await file
        .text()
        .then((text) => JSON.parse(text) as unknown)
        .catch(() => null);
      const isObject = typeof parsed === "object" && parsed !== null && !Array.isArray(parsed);
      return api<RootKey>("POST", "/v1/root-keys", { file: isObject ? parsed : {} });
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: rootKeysQuery.queryKey }),
  });
  return (
    <div className="flex flex-col gap-2">
      <Dropzone
        id={inputId}
        accept=".mkroot"
        icon={FileKey}
        title={<Trans>Import a root backup (.mkroot)</Trans>}
        hint={<Trans>Download it from the dashboard, under Root and issuers.</Trans>}
        ariaLabel={t`Root backup file`}
        isPending={importFile.isPending}
        onFile={(file) => importFile.mutate(file)}
      />
      <FormError error={importFile.error} />
      {importFile.isSuccess && (
        <Notice>
          <Trans>Root imported. Now upload the same file in the dashboard to delete the copy on the server.</Trans>
        </Notice>
      )}
    </div>
  );
}

function Signatures() {
  const { t } = useLingui();
  const signatures = useQuery(signaturesQuery);
  const rows = signatures.data ?? [];
  return (
    <ListCard
      title={t`Latest signatures`}
      description={t`The last ${SIGNATURES_SHOWN} certificates, revocation lists and brands signed here, newest first.`}
    >
      <Table label={t`Signatures`}>
        <TableHead>
          <tr>
            <Th>{t`Signed`}</Th>
            <Th>{t`Document`}</Th>
            <Th>{t`Subject`}</Th>
          </tr>
        </TableHead>
        <tbody>
          {rows.map((row) => (
            <TableRow key={row.id}>
              <Td className="whitespace-nowrap">{formatDateTime(row.signedAt)}</Td>
              <Td>
                <SignedDocument typ={row.typ} />
              </Td>
              <Td>
                <code translate="no" className="break-all font-mono text-xs">
                  {row.subject}
                </code>
              </Td>
            </TableRow>
          ))}
          <TableState
            columns={3}
            isLoading={signatures.isPending}
            error={signatures.error}
            isEmpty={rows.length === 0}
            emptyIcon={ScrollText}
            emptyTitle={t`Nothing signed yet`}
          />
        </tbody>
      </Table>
    </ListCard>
  );
}

export function Page() {
  const { t } = useLingui();
  const roots = useQuery(rootKeysQuery);
  return (
    <div className="flex flex-col gap-6">
      <title>{t`Roots`}</title>
      <PageHeader
        icon={KeyRound}
        title={t`Roots`}
        description={t`The private keys your apps trust. Keep this computer offline and back up its database.`}
      />
      <ListCard title={t`Imported roots`}>
        <ImportRoot />
        <FormError error={roots.error} />
        {roots.data && roots.data.length > 0 && (
          <ul className="flex flex-col gap-3">
            {roots.data.map((root) => (
              <RootItem key={root.kid} root={root} />
            ))}
          </ul>
        )}
      </ListCard>
      <Signatures />
    </div>
  );
}
