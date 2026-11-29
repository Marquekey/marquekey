import { Trans, useLingui } from "@lingui/react/macro";
import { ConfirmButton } from "@marquekey/ui/confirm-dialog.tsx";
import { FormError, Notice } from "@marquekey/ui/form.tsx";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { KeyRound } from "lucide-react";
import { api } from "../infra/api.ts";
import type { PortalLicense } from "../infra/types.ts";

export function LicenseKey({ license }: { license: PortalLicense }) {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const rotate = useMutation({
    mutationFn: () => api<{ sentTo: string[] }>("POST", `/v1/portal/licenses/${license.id}/rotate-key`),
    onSuccess: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: ["license", license.id] }),
        queryClient.invalidateQueries({ queryKey: ["licenses"] }),
      ]),
  });
  return (
    <section className="flex flex-col gap-3 rounded-xl border bg-card p-5" aria-labelledby="key-title">
      <h2 id="key-title" className="flex items-center gap-2 font-semibold">
        <KeyRound aria-hidden="true" className="size-4 text-ring" />
        <Trans>License key</Trans>
      </h2>
      <p className="font-mono text-sm" translate="no">
        {license.keyPrefix ? `${license.keyPrefix}••••••••••••` : "••••••••••••••••"}
      </p>
      <p className="text-muted-foreground text-sm">
        <Trans>For your security the full key is only sent by email. It is never shown here.</Trans>
      </p>
      {license.isManager ? (
        <div>
          <ConfirmButton
            variant="outline"
            size="sm"
            title={t`Rotate and email a new key?`}
            description={
              <Trans>The previous key stops activating new instances. Instances already running keep working.</Trans>
            }
            confirmLabel={t`Rotate and email`}
            onConfirm={() => rotate.mutate()}
          >
            <Trans>Rotate and email a new key</Trans>
          </ConfirmButton>
        </div>
      ) : (
        <p className="text-muted-foreground text-sm">
          <Trans>Only managers can rotate the key or ask for it by email.</Trans>
        </p>
      )}
      {rotate.isSuccess && (
        <Notice>
          <Trans>We sent a new license key to {rotate.data.sentTo.join(", ")}.</Trans>
        </Notice>
      )}
      <FormError error={rotate.error} />
    </section>
  );
}
