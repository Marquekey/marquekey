import { Trans, useLingui } from "@lingui/react/macro";
import { Button } from "@marquekey/ui/button.tsx";
import { Field, FormError, Notice, Textarea } from "@marquekey/ui/form.tsx";
import { FormSection } from "@marquekey/ui/form-section.tsx";
import { formatTime } from "@marquekey/ui/format.ts";
import { useInfiniteQuery, useMutation } from "@tanstack/react-query";
import { type FormEvent, useId, useState } from "react";
import { itemsOf } from "../infra/paged.ts";
import { backupManifest, backupsQuery } from "./backups.queries.ts";
import { checkManifest, identityLine, type ManifestCheck } from "./backups.recovery-key.ts";

export function VerifyBackupSection() {
  const { t } = useLingui();
  const keyId = useId();
  const backups = useInfiniteQuery(backupsQuery);
  const [pasted, setPasted] = useState("");
  const latest = itemsOf(backups.data).find((item) => item.status === "ok" && item.hasLocalCopy) ?? null;
  const verify = useMutation({
    mutationFn: async (id: string): Promise<ManifestCheck> => {
      const identity = identityLine(pasted);
      if (!identity) {
        return { isValid: false };
      }
      return checkManifest(identity, (await backupManifest(id)).manifest);
    },
  });
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (latest) {
      verify.mutate(latest.id);
    }
  }
  return (
    <FormSection
      title={t`Check your recovery key`}
      description={t`Your browser checks that the key you keep matches the newest backup on this server. The key stays in this page.`}
    >
      {latest ? (
        <form onSubmit={submit} className="flex flex-col gap-3" aria-label={t`Check the recovery key`}>
          <Field
            label={t`Recovery key`}
            htmlFor={keyId}
            hint={t`Backup of ${formatTime(latest.finishedAt)}. Paste the line that starts with AGE-SECRET-KEY-PQ-1.`}
          >
            <Textarea
              id={keyId}
              rows={2}
              isCode
              autoComplete="off"
              value={pasted}
              onChange={(event) => {
                setPasted(event.target.value);
                verify.reset();
              }}
            />
          </Field>
          <FormError error={verify.error} />
          {verify.data?.isValid === true && (
            <Notice>
              <Trans>This key opens the backup {verify.data.backupId}.</Trans>
            </Notice>
          )}
          {verify.data?.isValid === false && (
            <Notice tone="warning">
              <Trans>
                This key does not open the newest backup. Find the key you saved for it, or replace the key.
              </Trans>
            </Notice>
          )}
          <div>
            <Button type="submit" variant="outline" disabled={pasted.trim() === ""} isLoading={verify.isPending}>
              <Trans>Check the key</Trans>
            </Button>
          </div>
        </form>
      ) : (
        <p className="text-muted-foreground text-sm">
          <Trans>Once a backup finishes on this server, you can check your key against it here.</Trans>
        </p>
      )}
    </FormSection>
  );
}
