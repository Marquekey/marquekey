import { Trans, useLingui } from "@lingui/react/macro";
import { authRequest } from "@marquekey/ui/api-error.ts";
import { Button } from "@marquekey/ui/button.tsx";
import { ConfirmDialog } from "@marquekey/ui/confirm-dialog.tsx";
import { FormError } from "@marquekey/ui/form.tsx";
import { FormSection } from "@marquekey/ui/form-section.tsx";
import { formatDate } from "@marquekey/ui/format.ts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { KeyRound } from "lucide-react";
import { useState } from "react";
import { useAddPasskey } from "../auth/auth.add-passkey.ts";
import { useReauth } from "../infra/reauth.tsx";
import { authOptionsQuery } from "../infra/session.ts";
import { type Passkey, passkeysQuery } from "./profile.queries.ts";

export function PasskeysSection() {
  const { t } = useLingui();
  const options = useQuery(authOptionsQuery);
  const passkeys = useQuery({ ...passkeysQuery, enabled: options.data?.passkeysEnabled === true });
  const queryClient = useQueryClient();
  const withReauth = useReauth();
  const [removing, setRemoving] = useState<Passkey | null>(null);
  const refresh = () => queryClient.invalidateQueries();
  const add = useAddPasskey();
  const remove = useMutation({
    mutationFn: (passkey: Passkey) =>
      withReauth(() => authRequest("POST", "/passkey/delete-passkey", { id: passkey.id })),
    onSuccess: async () => {
      setRemoving(null);
      await refresh();
    },
  });

  if (!options.data?.passkeysEnabled) {
    return null;
  }

  return (
    <FormSection
      title={t`Passkeys`}
      description={t`Sign in with your fingerprint, face or security key. A passkey also counts as your second factor.`}
    >
      <div className="flex flex-col gap-3 rounded-xl border bg-card p-5">
        {(passkeys.data ?? []).length === 0 ? (
          <p className="text-muted-foreground text-sm">
            <Trans>You have no passkeys yet.</Trans>
          </p>
        ) : (
          <ul className="flex flex-col divide-y">
            {(passkeys.data ?? []).map((passkey) => (
              <li key={passkey.id} className="flex items-center gap-3 py-2.5 first:pt-0 last:pb-0">
                <KeyRound aria-hidden="true" className="size-4 text-muted-foreground" />
                <span className="min-w-0 flex-1 truncate text-sm">{passkey.name}</span>
                <span className="text-muted-foreground text-xs tabular-nums">{formatDate(passkey.createdAt)}</span>
                <Button variant="ghost" size="sm" onClick={() => setRemoving(passkey)}>
                  <Trans>Remove</Trans>
                </Button>
              </li>
            ))}
          </ul>
        )}
        <FormError error={add.error ?? passkeys.error} />
        <Button
          type="button"
          variant="outline"
          className="self-start"
          isLoading={add.isPending}
          onClick={() => add.mutate()}
        >
          <Trans>Add a passkey</Trans>
        </Button>
      </div>
      <ConfirmDialog
        open={removing !== null}
        onClose={() => setRemoving(null)}
        title={t`Remove this passkey?`}
        description={t`It stops working for signing in. Keep at least one second factor.`}
        confirmLabel={t`Remove passkey`}
        onConfirm={() => removing && remove.mutate(removing)}
        isPending={remove.isPending}
        error={remove.error}
      />
    </FormSection>
  );
}
