import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { sendJson as api } from "@marquekey/ui/api-error.ts";
import { Button } from "@marquekey/ui/button.tsx";
import { ConfirmDialog } from "@marquekey/ui/confirm-dialog.tsx";
import { CopyField } from "@marquekey/ui/copy-button.tsx";
import { Checkbox, FormError, Notice } from "@marquekey/ui/form.tsx";
import { FormCard } from "@marquekey/ui/form-section.tsx";
import { PageHeader } from "@marquekey/ui/page-header.tsx";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ShieldX } from "lucide-react";
import { useId, useState } from "react";
import { rootKeysQuery } from "../infra/queries.ts";
import { RootSelect } from "../infra/root-select.tsx";

export const route = "/revoke";
export const label = msg`Revoke issuers`;
export const order = 5;

interface Signed {
  revocation: string;
  seq: number;
  revoked: string[];
}

export function Page() {
  const { t } = useLingui();
  const formId = useId();
  const rootId = useId();
  const queryClient = useQueryClient();
  const roots = useQuery(rootKeysQuery);
  const [rootKid, setRootKid] = useState("");
  const [kids, setKids] = useState<string[]>([]);
  const [isConfirming, setIsConfirming] = useState(false);
  const root = roots.data?.find((item) => item.kid === rootKid);
  const candidates = root ? root.subs.filter((sub) => !root.revoked.includes(sub)) : [];
  const sign = useMutation({
    mutationFn: () => api<Signed>("POST", "/v1/revocations", { rootKid, kids }),
    onSuccess: async () => {
      setKids([]);
      await queryClient.invalidateQueries();
    },
  });
  return (
    <div className="flex flex-col gap-6">
      <title>{t`Revoke issuers`}</title>
      <PageHeader
        icon={ShieldX}
        title={t`Revoke issuers`}
        description={t`Sign a new revocation list with the issuers whose keys leaked. It keeps every issuer revoked before.`}
      />
      <FormCard
        id={formId}
        label={t`Revoke issuers`}
        onSubmit={(event) => {
          event.preventDefault();
          setIsConfirming(true);
        }}
        actions={
          <Button type="submit" variant="destructive" isLoading={sign.isPending} disabled={kids.length === 0}>
            <Trans>Sign the revocation list</Trans>
          </Button>
        }
      >
        <RootSelect
          id={rootId}
          roots={roots.data ?? []}
          value={rootKid}
          onChange={(kid) => {
            setRootKid(kid);
            setKids([]);
          }}
        />
        {root && candidates.length === 0 && (
          <p className="text-muted-foreground text-sm">
            <Trans>This root has no issuer left to revoke.</Trans>
          </p>
        )}
        {candidates.length > 0 && (
          <fieldset className="flex flex-col gap-1">
            <legend className="mb-1 font-medium text-sm">
              <Trans>Issuers to revoke</Trans>
            </legend>
            {candidates.map((sub) => (
              <Checkbox
                key={sub}
                label={sub}
                checked={kids.includes(sub)}
                onChange={(event) =>
                  setKids((current) =>
                    event.target.checked ? [...current, sub] : current.filter((kid) => kid !== sub),
                  )
                }
              />
            ))}
          </fieldset>
        )}
        <FormError error={roots.error ?? sign.error} />
      </FormCard>
      <ConfirmDialog
        open={isConfirming}
        onClose={() => setIsConfirming(false)}
        title={t`Revoke these issuers?`}
        description={
          <>
            <Trans>A revoked issuer cannot be restored: every list you sign from now on keeps it revoked.</Trans>
            <span className="mt-2 flex flex-col gap-1 font-mono text-foreground text-xs">
              {kids.map((kid) => (
                <span key={kid}>{kid}</span>
              ))}
            </span>
          </>
        }
        confirmLabel={t`Sign the revocation list`}
        onConfirm={() => sign.mutate()}
      />
      {sign.data && (
        <div className="flex flex-col gap-2">
          <Notice>
            <Trans>
              Revocation list {sign.data.seq} signed. Install the certificate of a new issuer first if you revoked the
              active one, then upload this list in the dashboard.
            </Trans>
          </Notice>
          <p className="text-sm">
            <Trans>Revoked issuers in this list:</Trans>
          </p>
          <ul className="flex flex-col gap-1 font-mono text-xs">
            {sign.data.revoked.map((kid) => (
              <li key={kid}>{kid}</li>
            ))}
          </ul>
          <CopyField value={sign.data.revocation} label={t`Copy the revocation list`} />
        </div>
      )}
    </div>
  );
}
