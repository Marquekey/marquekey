import { Trans, useLingui } from "@lingui/react/macro";
import { fieldMessageOf } from "@marquekey/ui/api-error.ts";
import { Button } from "@marquekey/ui/button.tsx";
import { Field, FormError, Input } from "@marquekey/ui/form.tsx";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link, useSearch } from "@tanstack/react-router";
import { useId, useState } from "react";
import { api } from "../infra/api.ts";
import { authOptionsQuery } from "../infra/session.ts";
import { AuthCard } from "./auth.forms.tsx";

export const route = "/setup";
export const access = "public";

export function Page() {
  const { t } = useLingui();
  const search = useSearch({ strict: false }) as { token?: string };
  const options = useQuery(authOptionsQuery);
  const ids = { vendor: useId(), name: useId(), email: useId(), password: useId() };
  const [form, setForm] = useState({ vendorName: "", name: "", email: "", password: "" });
  const setup = useMutation({
    mutationFn: () => api("POST", "/v1/setup", { ...form, token: search.token ?? "" }),
  });
  const minLength = options.data?.credentialRules.minLength ?? 12;
  const update = (key: keyof typeof form) => (event: { target: { value: string } }) =>
    setForm((current) => ({ ...current, [key]: event.target.value }));

  if (setup.isSuccess) {
    return (
      <AuthCard
        title={t`Your instance is ready`}
        description={t`Sign in with the account you just created. The dashboard asks you to set up a second factor right after.`}
      >
        <title>{t`Set up Marquekey`}</title>
        <Link
          to="/login"
          className="inline-flex h-11 items-center justify-center rounded-md bg-primary px-6 font-medium text-primary-foreground text-sm outline-none hover:bg-primary/88 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
        >
          <Trans>Go to sign in</Trans>
        </Link>
      </AuthCard>
    );
  }

  return (
    <AuthCard
      title={t`Set up Marquekey`}
      description={t`Create the owner of this instance. You become its operator and the owner of your company in it.`}
    >
      <title>{t`Set up Marquekey`}</title>
      <form
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          setup.mutate();
        }}
      >
        <Field
          label={t`Company name`}
          htmlFor={ids.vendor}
          error={fieldMessageOf(setup.error, "vendorName")}
          hint={t`The vendor that sells your products.`}
        >
          <Input
            id={ids.vendor}
            required
            autoComplete="organization"
            value={form.vendorName}
            onChange={update("vendorName")}
          />
        </Field>
        <Field label={t`Your name`} htmlFor={ids.name} error={fieldMessageOf(setup.error, "name")}>
          <Input id={ids.name} required autoComplete="name" value={form.name} onChange={update("name")} />
        </Field>
        <Field label={t`Email`} htmlFor={ids.email} error={fieldMessageOf(setup.error, "email")}>
          <Input
            id={ids.email}
            type="email"
            required
            spellCheck={false}
            autoComplete="email"
            value={form.email}
            onChange={update("email")}
          />
        </Field>
        <Field
          label={t`Password`}
          htmlFor={ids.password}
          error={fieldMessageOf(setup.error, "password")}
          hint={t`At least ${minLength} characters.`}
        >
          <Input
            id={ids.password}
            type="password"
            required
            minLength={minLength}
            autoComplete="new-password"
            value={form.password}
            onChange={update("password")}
          />
        </Field>
        <FormError error={setup.error} />
        <Button type="submit" size="lg" isLoading={setup.isPending} disabled={!search.token}>
          <Trans>Create the owner</Trans>
        </Button>
        {!search.token && (
          <p role="alert" className="text-destructive text-sm">
            <Trans>This page needs the setup link from the server. Open the full link the installer printed.</Trans>
          </p>
        )}
      </form>
    </AuthCard>
  );
}
