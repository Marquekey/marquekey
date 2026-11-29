import { Trans, useLingui } from "@lingui/react/macro";
import { fieldMessageOf } from "@marquekey/ui/api-error.ts";
import { Badge } from "@marquekey/ui/badge.tsx";
import { Button } from "@marquekey/ui/button.tsx";
import { ConfirmButton } from "@marquekey/ui/confirm-dialog.tsx";
import { Field, FormError, Input } from "@marquekey/ui/form.tsx";
import { FormCard } from "@marquekey/ui/form-section.tsx";
import { LoadingOrError } from "@marquekey/ui/page-state.tsx";
import { queryOptions, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
import { api } from "../infra/api.ts";
import { useReauth } from "../infra/reauth.tsx";

interface Turnstile {
  siteKey: string | null;
  isConfigured: boolean;
}

const TURNSTILE_KEY = ["operator-turnstile"] as const;

const turnstileQuery = queryOptions({
  queryKey: TURNSTILE_KEY,
  queryFn: () => api<Turnstile>("GET", "/v1/cloud/operator/turnstile"),
  retry: false,
});

function TurnstileForm({ turnstile }: { turnstile: Turnstile }) {
  const { t } = useLingui();
  const withReauth = useReauth();
  const queryClient = useQueryClient();
  const siteId = useId();
  const secretId = useId();
  const [form, setForm] = useState({ siteKey: turnstile.siteKey ?? "", secret: "" });
  const refresh = () => queryClient.invalidateQueries({ queryKey: TURNSTILE_KEY });
  const save = useMutation({
    mutationFn: () =>
      withReauth(() =>
        api("PUT", "/v1/cloud/operator/turnstile", { siteKey: form.siteKey.trim(), secret: form.secret.trim() }),
      ),
    onSuccess: async () => {
      setForm((current) => ({ ...current, secret: "" }));
      await refresh();
    },
  });
  const remove = useMutation({
    mutationFn: () => withReauth(() => api("DELETE", "/v1/cloud/operator/turnstile")),
    onSuccess: refresh,
  });
  return (
    <FormCard
      id="cloud-turnstile"
      label={t`Turnstile of the sign-up`}
      onSubmit={(event) => {
        event.preventDefault();
        save.mutate();
      }}
      actions={
        <>
          {turnstile.isConfigured && (
            <ConfirmButton
              variant="outline"
              disabled={remove.isPending}
              title={t`Remove the Turnstile secret?`}
              description={t`The sign-up stays closed until a new secret is saved.`}
              confirmLabel={t`Remove secret`}
              onConfirm={() => remove.mutate()}
            >
              <Trans>Remove secret</Trans>
            </ConfirmButton>
          )}
          <Button type="submit" disabled={save.isPending || form.siteKey.trim() === "" || form.secret.trim() === ""}>
            <Trans>Save Turnstile</Trans>
          </Button>
        </>
      }
    >
      <p className="text-muted-foreground text-sm">
        <Trans>
          The sign-up of new vendors asks for a Turnstile challenge. The secret can be saved but never read.
        </Trans>
      </p>
      <Badge tone={turnstile.isConfigured ? "success" : "warning"} hasGlyph>
        {turnstile.isConfigured ? t`Secret saved` : t`No secret`}
      </Badge>
      <Field label={t`Site key`} htmlFor={siteId} error={fieldMessageOf(save.error ?? remove.error, "siteKey")}>
        <Input
          id={siteId}
          autoComplete="off"
          maxLength={200}
          value={form.siteKey}
          onChange={(event) => setForm({ ...form, siteKey: event.target.value })}
        />
      </Field>
      <Field label={t`Secret`} htmlFor={secretId} error={fieldMessageOf(save.error ?? remove.error, "secret")}>
        <Input
          id={secretId}
          type="password"
          autoComplete="off"
          maxLength={500}
          value={form.secret}
          onChange={(event) => setForm({ ...form, secret: event.target.value })}
        />
      </Field>
      <FormError error={save.error ?? remove.error} />
    </FormCard>
  );
}

export function TurnstileSection() {
  const turnstile = useQuery(turnstileQuery);
  if (!turnstile.data) {
    return <LoadingOrError error={turnstile.error} />;
  }
  return <TurnstileForm key={turnstile.data.siteKey ?? "none"} turnstile={turnstile.data} />;
}
