import { Trans, useLingui } from "@lingui/react/macro";
import { Button } from "@marquekey/ui/button.tsx";
import { CopyTextButton } from "@marquekey/ui/copy-button.tsx";
import { Dialog } from "@marquekey/ui/dialog.tsx";
import { Field, FormError, Textarea } from "@marquekey/ui/form.tsx";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useEffect, useId, useState } from "react";
import { api } from "../infra/api.ts";
import { downloadFile } from "../infra/download.ts";
import { useReauth } from "../infra/reauth.tsx";
import { QUERY_KEYS, type RecoveryKey, recoveryKeyQuery } from "./backups.queries.ts";
import { identityLine, keyFileOf, manifestKeyOf, type NewRecoveryKey, newRecoveryKey } from "./backups.recovery-key.ts";

function download(text: string) {
  downloadFile("marquekey-recovery-key.txt", text, "text/plain");
}

export function RecoveryKeyDialog({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const { t } = useLingui();
  const withReauth = useReauth();
  const queryClient = useQueryClient();
  const pastedId = useId();
  const [key, setKey] = useState<NewRecoveryKey | null>(null);
  const [createdAt] = useState(() => new Date());
  const [pasted, setPasted] = useState("");
  const [mismatch, setMismatch] = useState(false);

  useEffect(() => {
    let isCurrent = true;
    void newRecoveryKey().then((created) => {
      if (isCurrent) {
        setKey(created);
      }
    });
    return () => {
      isCurrent = false;
    };
  }, []);

  const confirm = useMutation({
    gcTime: 0,
    mutationFn: async (created: NewRecoveryKey) => {
      const manifestKey = await manifestKeyOf(created.identity);
      return withReauth(() =>
        api<RecoveryKey>("PUT", "/v1/recovery-key", { recipient: created.recipient, manifestKey }),
      );
    },
    onSuccess: async (saved) => {
      queryClient.setQueryData(recoveryKeyQuery.queryKey, saved);
      await queryClient.invalidateQueries({ queryKey: QUERY_KEYS.backups });
      onSaved();
    },
  });

  const keyFile = key ? keyFileOf(key, window.location.origin, createdAt) : "";

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!key) {
      return;
    }
    const matches = identityLine(pasted) === key.identity;
    setMismatch(!matches);
    if (matches) {
      confirm.mutate(key);
    }
  }

  return (
    <Dialog
      open
      onClose={onClose}
      isDismissable={!confirm.isPending}
      title={t`Save the recovery key`}
      description={t`Your browser made this key and never sends it. The server keeps the public key, to encrypt backups, and a check value, to sign their manifests; with those it cannot open a backup. Without this file nobody can restore one.`}
    >
      <div className="flex flex-col gap-4 text-sm">
        {key ? (
          <>
            <code
              translate="no"
              className="break-all rounded-md border bg-muted px-3 py-2 font-mono text-xs"
              data-testid="recovery-key-line"
            >
              {key.identity}
            </code>
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" size="sm" onClick={() => download(keyFile)}>
                <Trans>Download the key file</Trans>
              </Button>
              <CopyTextButton size="sm" value={key.identity} />
            </div>
            <form onSubmit={submit} className="flex flex-col gap-3" aria-label={t`Confirm the recovery key`}>
              <Field
                label={t`Paste the key you saved`}
                htmlFor={pastedId}
                hint={t`This proves the copy you keep works. The key never leaves your browser.`}
              >
                <Textarea
                  id={pastedId}
                  rows={3}
                  isCode
                  autoComplete="off"
                  value={pasted}
                  aria-invalid={mismatch || undefined}
                  onChange={(event) => {
                    setPasted(event.target.value);
                    setMismatch(false);
                  }}
                />
              </Field>
              {mismatch && (
                <p role="alert" className="text-destructive text-sm">
                  <Trans>This is not the key above. Paste the line that starts with AGE-SECRET-KEY-PQ-1.</Trans>
                </p>
              )}
              <FormError error={confirm.error} />
              <div className="flex flex-wrap justify-end gap-2">
                <Button type="button" variant="outline" onClick={onClose} disabled={confirm.isPending}>
                  <Trans>Cancel</Trans>
                </Button>
                <Button type="submit" disabled={pasted.trim() === ""} isLoading={confirm.isPending}>
                  <Trans>Use this recovery key</Trans>
                </Button>
              </div>
            </form>
          </>
        ) : (
          <p className="text-muted-foreground" role="status">
            <Trans>Creating the key…</Trans>
          </p>
        )}
      </div>
    </Dialog>
  );
}
