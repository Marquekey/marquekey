import { Trans, useLingui } from "@lingui/react/macro";
import { fieldMessageOf } from "@marquekey/ui/api-error.ts";
import { Button } from "@marquekey/ui/button.tsx";
import { Field, FormError, Input } from "@marquekey/ui/form.tsx";
import { LoadingOrError } from "@marquekey/ui/page-state.tsx";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link, useSearch } from "@tanstack/react-router";
import { useId, useState } from "react";
import { AuthCard } from "../auth/auth.forms.tsx";
import { api } from "../infra/api.ts";
import { authOptionsQuery } from "../infra/session.ts";
import { roleLabel } from "../roles/roles.labels.ts";

export const route = "/invitations/accept";
export const access = "public";

interface Lookup {
  email: string;
  role: Parameters<typeof roleLabel>[0];
  vendorName: string;
  hasAccount: boolean;
}

export function Page() {
  const { t, i18n } = useLingui();
  const search = useSearch({ strict: false }) as { token?: string };
  const token = search.token ?? "";
  const options = useQuery(authOptionsQuery);
  const nameId = useId();
  const passwordId = useId();
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const lookup = useQuery({
    queryKey: ["invitation", token],
    queryFn: () => api<Lookup>("POST", "/v1/invitations/lookup", { token }),
    retry: false,
  });
  const accept = useMutation({
    mutationFn: () =>
      api("POST", "/v1/invitations/accept", lookup.data?.hasAccount ? { token } : { token, name, password }),
  });
  const minLength = options.data?.credentialRules.minLength ?? 12;

  if (!lookup.data) {
    return (
      <AuthCard title={t`Join your team`}>
        <title>{t`Join your team`}</title>
        <LoadingOrError error={lookup.error} />
      </AuthCard>
    );
  }
  const invitation = lookup.data;
  const role = i18n._(roleLabel(invitation.role));

  if (accept.isSuccess) {
    return (
      <AuthCard
        title={t`You joined ${invitation.vendorName}`}
        description={t`Sign in and set up a second factor to open the dashboard.`}
      >
        <title>{t`Join your team`}</title>
        <Link to="/login" className="font-medium text-link text-sm underline-offset-4 hover:underline">
          <Trans>Go to sign in</Trans>
        </Link>
      </AuthCard>
    );
  }

  return (
    <AuthCard
      title={t`Join ${invitation.vendorName}`}
      description={t`You were invited as ${role} with ${invitation.email}.`}
    >
      <title>{t`Join your team`}</title>
      <form
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          accept.mutate();
        }}
      >
        {invitation.hasAccount ? (
          <p className="text-pretty text-muted-foreground text-sm">
            <Trans>
              You already have an account. Sign in with {invitation.email} in this browser first, then accept.
            </Trans>{" "}
            <Link
              to="/login"
              search={{ next: `/invitations/accept?token=${encodeURIComponent(token)}` }}
              className="font-medium text-link underline-offset-4 hover:underline"
            >
              <Trans>Sign in</Trans>
            </Link>
          </p>
        ) : (
          <>
            <Field label={t`Your name`} htmlFor={nameId} error={fieldMessageOf(accept.error, "name")}>
              <Input
                id={nameId}
                required
                autoComplete="name"
                value={name}
                onChange={(event) => setName(event.target.value)}
              />
            </Field>
            <Field
              label={t`Password`}
              htmlFor={passwordId}
              error={fieldMessageOf(accept.error, "password")}
              hint={t`At least ${minLength} characters.`}
            >
              <Input
                id={passwordId}
                type="password"
                required
                minLength={minLength}
                autoComplete="new-password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
              />
            </Field>
          </>
        )}
        <FormError error={accept.error} />
        <Button type="submit" size="lg" isLoading={accept.isPending}>
          <Trans>Accept the invitation</Trans>
        </Button>
      </form>
    </AuthCard>
  );
}
