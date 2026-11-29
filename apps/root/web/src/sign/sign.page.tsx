import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { SETTINGS } from "@marquekey/platform/trust/trust.settings";
import { sendJson as api } from "@marquekey/ui/api-error.ts";
import { Button, buttonVariants } from "@marquekey/ui/button.tsx";
import { ConfirmDialog } from "@marquekey/ui/confirm-dialog.tsx";
import { CopyField } from "@marquekey/ui/copy-button.tsx";
import { Field, FormError, Input, Notice, Textarea } from "@marquekey/ui/form.tsx";
import { FormCard } from "@marquekey/ui/form-section.tsx";
import { formatDate } from "@marquekey/ui/format.ts";
import { PageHeader } from "@marquekey/ui/page-header.tsx";
import { Select } from "@marquekey/ui/select.tsx";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { BadgeCheck, Download } from "lucide-react";
import { useId, useState } from "react";
import {
  certificateFileUrl,
  certificatesQuery,
  clientsPath,
  clientsQuery,
  rootKeysQuery,
  signaturesQuery,
} from "../infra/queries.ts";
import { RootSelect } from "../infra/root-select.tsx";
import { rangeOf } from "../infra/setting-range.ts";
import { asksEveryFeature, CeilingFields, type CeilingText, ceilingOf } from "./sign.ceiling.tsx";
import { canBeForClient, isResellerRequest, requestClaims } from "./sign.request.ts";

export const route = "/sign";
export const label = msg`Sign a certificate`;
export const order = 2;

const TERMS = {
  days: SETTINGS["issuer.certificateDays"],
  graceDays: SETTINGS["issuer.certificateGraceDays"],
  maxDocumentDays: SETTINGS["issuer.maxDocumentDays"],
} as const;

type Term = keyof typeof TERMS;

const OWN_ISSUER = "own";

interface Signed {
  id: string;
  certificate: string;
  sub: string;
  productId: string;
  mode: "test" | "live";
  exp: string;
}

function TermField({ term, value, onChange }: { term: Term; value: number; onChange: (value: number) => void }) {
  const { t } = useLingui();
  const id = useId();
  const labels: Record<Term, string> = {
    days: t`Certificate life in days`,
    graceDays: t`Grace after it expires, in days`,
    maxDocumentDays: t`Longest license document, in days`,
  };
  return (
    <Field label={labels[term]} htmlFor={id}>
      <Input
        id={id}
        type="number"
        inputMode="numeric"
        required
        {...rangeOf(TERMS[term])}
        value={value}
        onChange={(event) => onChange(Number(event.target.value))}
      />
    </Field>
  );
}

export function Page() {
  const { t } = useLingui();
  const formId = useId();
  const rootId = useId();
  const requestId = useId();
  const forId = useId();
  const nameId = useId();
  const queryClient = useQueryClient();
  const roots = useQuery(rootKeysQuery);
  const clients = useQuery(clientsQuery);
  const [rootKid, setRootKid] = useState("");
  const [chosenFor, setChosenFor] = useState("");
  const [name, setName] = useState("");
  const [ceilingEdits, setCeilingEdits] = useState<Partial<CeilingText>>({});
  const [request, setRequest] = useState("");
  const [terms, setTerms] = useState<Record<Term, number>>({
    days: TERMS.days.default,
    graceDays: TERMS.graceDays.default,
    maxDocumentDays: TERMS.maxDocumentDays.default,
  });
  const [isConfirmingAll, setIsConfirmingAll] = useState(false);
  const claims = requestClaims(request);
  const isFromReseller = isResellerRequest(claims);
  const isClientAllowed = canBeForClient(claims);
  const signedFor =
    (chosenFor === OWN_ISSUER && isFromReseller) || (chosenFor !== OWN_ISSUER && !isClientAllowed) ? "" : chosenFor;
  const isOwnIssuer = signedFor === OWN_ISSUER;
  const isReseller = signedFor !== "" && !isOwnIssuer;
  const activeClients = (clients.data ?? []).filter((client) => client.archivedAt === null);
  const sign = useMutation({
    mutationFn: () =>
      api<Signed>("POST", "/v1/certificates", {
        rootKid,
        clientId: isReseller ? signedFor : null,
        request: request.trim(),
        ...(name.trim() === "" ? {} : { name: name.trim() }),
        ...terms,
        ...(isReseller ? { ceiling: ceilingOf(ceilingEdits, t`Limits look like seats=10, nodes=2`) } : {}),
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: signaturesQuery.queryKey });
      queryClient.invalidateQueries({ queryKey: certificatesQuery.queryKey });
      queryClient.invalidateQueries({ queryKey: clientsQuery.queryKey });
    },
  });
  return (
    <div className="flex flex-col gap-6">
      <title>{t`Sign a certificate`}</title>
      <PageHeader
        icon={BadgeCheck}
        title={t`Sign a certificate`}
        description={t`Paste the issuer request from the dashboard and say who it is for. A reseller gets a ceiling; your own issuer does not.`}
      />
      <FormCard
        id={formId}
        label={t`Sign a certificate`}
        onSubmit={(event) => {
          event.preventDefault();
          if (isReseller && asksEveryFeature(ceilingEdits)) {
            setIsConfirmingAll(true);
            return;
          }
          sign.mutate();
        }}
        actions={
          <Button type="submit" isLoading={sign.isPending} disabled={signedFor === ""}>
            <Trans>Sign the certificate</Trans>
          </Button>
        }
      >
        <RootSelect id={rootId} roots={roots.data ?? []} value={rootKid} onChange={setRootKid} />
        <Field label={t`Issuer request`} htmlFor={requestId}>
          <Textarea
            id={requestId}
            required
            isCode
            rows={5}
            autoComplete="off"
            value={request}
            onChange={(event) => setRequest(event.target.value)}
          />
        </Field>
        {claims?.aud && (
          <p className="text-muted-foreground text-sm">
            <Trans>
              For product {claims.aud} in {claims.mod} mode.
            </Trans>
          </p>
        )}
        <Field
          label={t`Who is this certificate for?`}
          htmlFor={forId}
          hint={
            <>
              {isFromReseller && (
                <>
                  <Trans>This request is from a reseller: choose its client.</Trans>{" "}
                </>
              )}
              <Link to={clientsPath} className="text-link underline underline-offset-4">
                <Trans>Add a client for a new reseller</Trans>
              </Link>
            </>
          }
        >
          <Select id={forId} required value={signedFor} onChange={(event) => setChosenFor(event.target.value)}>
            <option value="" disabled>
              {t`Choose who it is for`}
            </option>
            <option value={OWN_ISSUER} disabled={isFromReseller}>
              {t`Your own issuer`}
            </option>
            {activeClients.map((client) => (
              <option key={client.id} value={client.id} disabled={!isClientAllowed}>
                {`${client.name} (${client.slug})`}
              </option>
            ))}
          </Select>
        </Field>
        <Field
          label={t`Name inside the certificate`}
          htmlFor={nameId}
          hint={t`Optional. Empty uses the name of the client, or the one in the request.`}
        >
          <Input id={nameId} value={name} autoComplete="off" onChange={(event) => setName(event.target.value)} />
        </Field>
        {isReseller && (
          <CeilingFields
            want={claims?.want}
            edits={ceilingEdits}
            onChange={(edit) => setCeilingEdits((current) => ({ ...current, ...edit }))}
          />
        )}
        <div className="grid gap-4 sm:grid-cols-3">
          {(Object.keys(TERMS) as Term[]).map((term) => (
            <TermField
              key={term}
              term={term}
              value={terms[term]}
              onChange={(value) => setTerms((current) => ({ ...current, [term]: value }))}
            />
          ))}
        </div>
        <FormError error={roots.error ?? clients.error ?? sign.error} />
      </FormCard>
      <ConfirmDialog
        open={isConfirmingAll}
        onClose={() => setIsConfirmingAll(false)}
        title={t`Let this reseller sell every feature?`}
        description={t`With * the certificate covers every feature of the product, including the ones you add later.`}
        confirmLabel={t`Sign with every feature`}
        onConfirm={() => sign.mutate()}
      />
      {sign.data && (
        <div className="flex flex-col gap-2">
          <Notice>
            <Trans>
              Certificate for {sign.data.sub}, valid until {formatDate(sign.data.exp)}. Install it in the dashboard on
              that issuer.
            </Trans>
          </Notice>
          <CopyField value={sign.data.certificate} label={t`Copy the certificate`} />
          <a
            href={certificateFileUrl(sign.data.id)}
            download
            className={buttonVariants({ variant: "outline", className: "self-start" })}
          >
            <Download aria-hidden="true" />
            <Trans>Download the certificate</Trans>
          </a>
        </div>
      )}
    </div>
  );
}
