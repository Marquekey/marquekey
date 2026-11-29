import { Trans, useLingui } from "@lingui/react/macro";
import { Button } from "@marquekey/ui/button.tsx";
import { Field, FormError, Input, Notice } from "@marquekey/ui/form.tsx";
import { useMutation } from "@tanstack/react-query";
import { useSearch } from "@tanstack/react-router";
import { useId, useState } from "react";
import { AuthCard, safeNext } from "../../auth/auth.forms.tsx";
import { api } from "../../infra/api.ts";
import type { Discovered } from "./sso.queries.ts";
import { ConnectionChoices, OtherMethodLink } from "./sso.sign-in.tsx";

export const route = "/sso";
export const access = "public";

export function Page() {
  const { t } = useLingui();
  const search = useSearch({ strict: false }) as { next?: string };
  const next = safeNext(search.next);
  const emailId = useId();
  const [email, setEmail] = useState("");
  const discover = useMutation({
    mutationFn: () => api<Discovered>("GET", `/v1/sso/discovery?email=${encodeURIComponent(email.trim())}`),
  });
  return (
    <AuthCard
      title={t`Sign in with SSO`}
      description={t`Enter your work email. Marquekey finds the identity provider of your company.`}
    >
      <title>{t`Sign in with SSO`}</title>
      <form
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          discover.mutate();
        }}
      >
        <Field label={t`Work email`} htmlFor={emailId}>
          <Input
            id={emailId}
            type="email"
            autoComplete="username"
            spellCheck={false}
            required
            value={email}
            onChange={(event) => setEmail(event.target.value)}
          />
        </Field>
        <FormError error={discover.error} />
        {discover.data?.items.length === 0 && (
          <Notice tone="info">
            <Trans>No SSO is set up for this email domain. Sign in with your email and password.</Trans>
          </Notice>
        )}
        <Button
          type="submit"
          size="lg"
          variant={discover.data?.items.length ? "outline" : "default"}
          isLoading={discover.isPending}
        >
          {discover.data?.items.length ? <Trans>Search another email</Trans> : <Trans>Find my sign-in</Trans>}
        </Button>
      </form>
      {discover.data && discover.data.items.length > 0 && <ConnectionChoices found={discover.data} next={next} />}
      <OtherMethodLink />
    </AuthCard>
  );
}
