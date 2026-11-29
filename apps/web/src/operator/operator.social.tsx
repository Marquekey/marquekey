import { Trans, useLingui } from "@lingui/react/macro";
import { fieldMessageOf } from "@marquekey/ui/api-error.ts";
import { Badge } from "@marquekey/ui/badge.tsx";
import { Button } from "@marquekey/ui/button.tsx";
import { ConfirmButton } from "@marquekey/ui/confirm-dialog.tsx";
import { CopyButton } from "@marquekey/ui/copy-button.tsx";
import { Field, FormError, Input } from "@marquekey/ui/form.tsx";
import { FormSection } from "@marquekey/ui/form-section.tsx";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
import { api } from "../infra/api.ts";
import { useReauth } from "../infra/reauth.tsx";
import { SOCIAL_NAMES } from "../infra/social.ts";
import { type Provider, socialProvidersQuery } from "./operator.queries.ts";

function ProviderForm({ provider }: { provider: Provider }) {
  const { t } = useLingui();
  const withReauth = useReauth();
  const queryClient = useQueryClient();
  const clientId = useId();
  const secretId = useId();
  const [form, setForm] = useState({ clientId: provider.clientId ?? "", clientSecret: "" });
  const refresh = () => queryClient.invalidateQueries();
  const save = useMutation({
    mutationFn: () =>
      withReauth(() =>
        api("PUT", `/v1/social-providers/${provider.provider}`, {
          clientId: form.clientId,
          ...(form.clientSecret && { clientSecret: form.clientSecret }),
        }),
      ),
    onSuccess: async () => {
      setForm((current) => ({ ...current, clientSecret: "" }));
      await refresh();
    },
  });
  const remove = useMutation({
    mutationFn: () => withReauth(() => api("DELETE", `/v1/social-providers/${provider.provider}`)),
    onSuccess: refresh,
  });
  const name = SOCIAL_NAMES[provider.provider];
  return (
    <form
      aria-label={name}
      className="flex flex-col gap-4 rounded-xl border bg-card p-5"
      onSubmit={(event) => {
        event.preventDefault();
        save.mutate();
      }}
    >
      <div className="flex items-center gap-3">
        <h3 className="flex-1 font-semibold">{name}</h3>
        {provider.isConfigured ? (
          <Badge tone="success" hasGlyph>
            <Trans>On</Trans>
          </Badge>
        ) : (
          <Badge hasGlyph>
            <Trans>Off</Trans>
          </Badge>
        )}
      </div>
      <div className="flex flex-col gap-1">
        <span className="text-muted-foreground text-xs">
          <Trans>Callback URL for the OAuth app</Trans>
        </span>
        <div className="flex items-center gap-2 rounded-lg border bg-background py-1 pr-1 pl-3">
          <code translate="no" className="min-w-0 flex-1 break-all font-mono text-xs">
            {provider.redirectUrl}
          </code>
          <CopyButton value={provider.redirectUrl} />
        </div>
      </div>
      <Field label={t`Client ID`} htmlFor={clientId} error={fieldMessageOf(save.error ?? remove.error, "clientId")}>
        <Input
          id={clientId}
          required
          spellCheck={false}
          autoComplete="off"
          value={form.clientId}
          onChange={(event) => setForm((current) => ({ ...current, clientId: event.target.value }))}
        />
      </Field>
      <Field
        label={t`Client secret`}
        htmlFor={secretId}
        error={fieldMessageOf(save.error ?? remove.error, "clientSecret")}
        hint={provider.isConfigured ? t`Leave it empty to keep the saved secret.` : undefined}
      >
        <Input
          id={secretId}
          type="password"
          required={!provider.isConfigured}
          autoComplete="off"
          value={form.clientSecret}
          onChange={(event) => setForm((current) => ({ ...current, clientSecret: event.target.value }))}
        />
      </Field>
      <FormError error={save.error ?? remove.error} />
      <div className="flex flex-wrap justify-end gap-2">
        {provider.isConfigured && (
          <ConfirmButton
            variant="ghost"
            isLoading={remove.isPending}
            title={t`Turn off ${name}?`}
            description={t`People who sign in with ${name} use their password or a passkey instead.`}
            confirmLabel={t`Turn off ${name}`}
            onConfirm={() => remove.mutate()}
          >
            <Trans>Turn off</Trans>
          </ConfirmButton>
        )}
        <Button type="submit" isLoading={save.isPending}>
          <Trans>Save {name}</Trans>
        </Button>
      </div>
    </form>
  );
}

export function SocialProvidersSection() {
  const { t } = useLingui();
  const providers = useQuery(socialProvidersQuery);
  return (
    <FormSection
      title={t`Sign in with GitHub or Google`}
      description={t`Existing users can link these accounts. Nobody signs up through them: people join by invitation.`}
    >
      <FormError error={providers.error} />
      <div className="grid gap-3 lg:grid-cols-2">
        {(providers.data?.data ?? []).map((provider) => (
          <ProviderForm key={provider.provider} provider={provider} />
        ))}
      </div>
    </FormSection>
  );
}
