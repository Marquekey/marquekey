import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { SETTINGS as DISTRIBUTION_SETTINGS } from "@marquekey/platform/distribution/distribution.settings";
import { SETTINGS as TRUST_SETTINGS } from "@marquekey/platform/trust/trust.settings";
import { sendJson as api } from "@marquekey/ui/api-error.ts";
import { Badge } from "@marquekey/ui/badge.tsx";
import { Button } from "@marquekey/ui/button.tsx";
import { CopyField } from "@marquekey/ui/copy-button.tsx";
import { Field, FormError, Input, Notice, Textarea } from "@marquekey/ui/form.tsx";
import { FormCard } from "@marquekey/ui/form-section.tsx";
import { formatDate } from "@marquekey/ui/format.ts";
import { ListCard } from "@marquekey/ui/list-card.tsx";
import { PageHeader } from "@marquekey/ui/page-header.tsx";
import { Table, TableHead, TableRow, TableState, Td, Th } from "@marquekey/ui/table.tsx";
import { queryOptions, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Stamp } from "lucide-react";
import { useId, useState } from "react";
import { rootKeysQuery } from "../infra/queries.ts";
import { RootSelect } from "../infra/root-select.tsx";
import { rangeOf } from "../infra/setting-range.ts";

export const route = "/distribution-issuers";
export const label = msg`Distribution issuers`;
export const order = 6;

interface DistributionIssuer {
  kid: string;
  rootKid: string;
  productId: string;
  mode: "test" | "live";
  certificate: string;
  exp: string;
  isActive: boolean;
  isRevoked: boolean;
}

const DAYS = DISTRIBUTION_SETTINGS["distribution.certificateDays"];
const GRACE_DAYS = TRUST_SETTINGS["issuer.certificateGraceDays"];

const issuersQuery = queryOptions({
  queryKey: ["distribution-issuers"],
  queryFn: () => api<DistributionIssuer[]>("GET", "/v1/distribution-issuers"),
});

function NewIssuer() {
  const { t } = useLingui();
  const formId = useId();
  const rootId = useId();
  const daysId = useId();
  const graceId = useId();
  const queryClient = useQueryClient();
  const roots = useQuery(rootKeysQuery);
  const [rootKid, setRootKid] = useState("");
  const [days, setDays] = useState(String(DAYS.default));
  const [graceDays, setGraceDays] = useState(String(GRACE_DAYS.default));
  const create = useMutation({
    mutationFn: () =>
      api<DistributionIssuer>("POST", "/v1/distribution-issuers", {
        rootKid,
        days: Number(days),
        graceDays: Number(graceDays),
      }),
    onSuccess: () => queryClient.invalidateQueries(),
  });
  return (
    <FormCard
      id={formId}
      label={t`New distribution issuer`}
      onSubmit={(event) => {
        event.preventDefault();
        create.mutate();
      }}
      actions={
        <Button type="submit" isLoading={create.isPending} disabled={!rootKid}>
          <Trans>Create issuer</Trans>
        </Button>
      }
    >
      <RootSelect id={rootId} roots={roots.data ?? []} value={rootKid} onChange={setRootKid} />
      <Field label={t`Certificate life in days`} htmlFor={daysId}>
        <Input
          id={daysId}
          type="number"
          inputMode="numeric"
          {...rangeOf(DAYS)}
          required
          value={days}
          onChange={(event) => setDays(event.target.value)}
        />
      </Field>
      <Field label={t`Grace in days`} htmlFor={graceId}>
        <Input
          id={graceId}
          type="number"
          inputMode="numeric"
          {...rangeOf(GRACE_DAYS)}
          required
          value={graceDays}
          onChange={(event) => setGraceDays(event.target.value)}
        />
      </Field>
      <FormError error={roots.error ?? create.error} />
    </FormCard>
  );
}

function SignBrand() {
  const { t } = useLingui();
  const formId = useId();
  const requestId = useId();
  const [text, setText] = useState("");
  const sign = useMutation({
    mutationFn: () => {
      let request: unknown;
      try {
        request = JSON.parse(text);
      } catch {
        throw new Error(t`The brand request is not valid JSON`);
      }
      return api<{ token: string }>("POST", "/v1/distribution-issuers/sign", { request });
    },
  });
  return (
    <FormCard
      id={formId}
      label={t`Sign a brand`}
      onSubmit={(event) => {
        event.preventDefault();
        sign.mutate();
      }}
      actions={
        <Button type="submit" isLoading={sign.isPending} disabled={text.trim() === ""}>
          <Trans>Sign brand</Trans>
        </Button>
      }
    >
      <Field label={t`Brand request from the dashboard`} htmlFor={requestId}>
        <Textarea id={requestId} isCode rows={6} value={text} onChange={(event) => setText(event.target.value)} />
      </Field>
      <FormError error={sign.error} />
      {sign.data && (
        <div className="flex flex-col gap-2">
          <Notice>
            <Trans>Brand signed. Paste this signature in the dashboard.</Trans>
          </Notice>
          <CopyField value={sign.data.token} label={t`Copy the signature`} />
        </div>
      )}
    </FormCard>
  );
}

function IssuerStatus({ issuer }: { issuer: DistributionIssuer }) {
  if (issuer.isRevoked) {
    return (
      <Badge tone="destructive">
        <Trans>Revoked</Trans>
      </Badge>
    );
  }
  if (issuer.isActive) {
    return (
      <Badge tone="success">
        <Trans>Active</Trans>
      </Badge>
    );
  }
  return (
    <Badge tone="neutral">
      <Trans>Replaced</Trans>
    </Badge>
  );
}

function IssuerList({
  issuers,
  isLoading,
  error,
}: {
  issuers: DistributionIssuer[];
  isLoading: boolean;
  error: unknown;
}) {
  const { t } = useLingui();
  return (
    <ListCard
      title={t`Issuers`}
      description={t`Only the active issuer of each root signs brands. Copy its certificate to the dashboard.`}
    >
      <Table label={t`Distribution issuers`}>
        <TableHead>
          <tr>
            <Th>{t`Issuer`}</Th>
            <Th>{t`Product`}</Th>
            <Th>{t`Status`}</Th>
            <Th>{t`Expires`}</Th>
            <Th align="end">{t`Certificate`}</Th>
          </tr>
        </TableHead>
        <tbody>
          {issuers.map((issuer) => (
            <TableRow key={issuer.kid}>
              <Td>
                <code translate="no" className="break-all font-mono text-xs">
                  {issuer.kid}
                </code>
              </Td>
              <Td>
                <div className="flex flex-wrap items-center gap-2">
                  <code translate="no" className="break-all font-mono text-xs">
                    {issuer.productId}
                  </code>
                  <Badge tone={issuer.mode === "live" ? "success" : "warning"}>
                    {issuer.mode === "live" ? <Trans>Live</Trans> : <Trans>Test</Trans>}
                  </Badge>
                </div>
              </Td>
              <Td>
                <IssuerStatus issuer={issuer} />
              </Td>
              <Td className="whitespace-nowrap">{formatDate(issuer.exp)}</Td>
              <Td align="end" className="min-w-48">
                {issuer.isActive && (
                  <CopyField value={issuer.certificate} label={t`Copy the certificate of ${issuer.kid}`} />
                )}
              </Td>
            </TableRow>
          ))}
          <TableState
            columns={5}
            isLoading={isLoading}
            error={error}
            isEmpty={issuers.length === 0}
            emptyIcon={Stamp}
            emptyTitle={t`No distribution issuers yet`}
            emptyDescription={t`Create one for each root whose product sells through distributions.`}
          />
        </tbody>
      </Table>
    </ListCard>
  );
}

export function Page() {
  const { t } = useLingui();
  const issuers = useQuery(issuersQuery);
  return (
    <div className="flex flex-col gap-6">
      <title>{t`Distribution issuers`}</title>
      <PageHeader
        icon={Stamp}
        title={t`Distribution issuers`}
        description={t`Issuers that sign only brands. Their keys stay on this computer and they can never sign licenses.`}
      />
      <NewIssuer />
      <IssuerList issuers={issuers.data ?? []} isLoading={issuers.isPending} error={issuers.error} />
      <SignBrand />
    </div>
  );
}
