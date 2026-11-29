import { Trans, useLingui } from "@lingui/react/macro";
import { fieldMessageOf } from "@marquekey/ui/api-error.ts";
import { Button } from "@marquekey/ui/button.tsx";
import { Field, FormError, Input } from "@marquekey/ui/form.tsx";
import { LoadingOrError } from "@marquekey/ui/page-state.tsx";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Navigate } from "@tanstack/react-router";
import { useState } from "react";
import { api } from "../infra/api.ts";
import { storeBasepath } from "../infra/mode.ts";
import { meQuery } from "../infra/queries.ts";
import { takeReturn } from "../infra/return-to.ts";
import type { StoreAccount } from "../infra/types.ts";

export const route = "/complete-account";

const MAX_LENGTH = 200;

export function Page() {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const [name, setName] = useState("");
  const [companyName, setCompanyName] = useState("");
  const [submitted, setSubmitted] = useState(false);
  const me = useQuery(meQuery);
  const save = useMutation({
    mutationFn: () =>
      api<StoreAccount>("PATCH", "/v1/store/me", { name: name.trim(), companyName: companyName.trim() }),
    onSuccess: (account) => {
      queryClient.setQueryData(meQuery.queryKey, account);
      window.location.replace(takeReturn() ?? `${storeBasepath(window.location.pathname)}/`);
    },
  });
  if (me.isPending || me.isError) {
    return <LoadingOrError error={me.error} />;
  }
  if (!me.data) {
    return <Navigate to="/sign-in" replace />;
  }
  const isNameMissing = !name.trim();
  const isCompanyMissing = !companyName.trim();
  const nameError = submitted && isNameMissing ? t`Enter your name` : undefined;
  const companyError = submitted && isCompanyMissing ? t`Enter your company name` : undefined;
  return (
    <div className="mx-auto flex max-w-sm flex-col gap-6 py-10">
      <title>{t`Complete your account`}</title>
      <div>
        <h1 className="font-semibold text-2xl tracking-[-0.02em]">
          <Trans>Complete your account</Trans>
        </h1>
        <p className="mt-1 text-muted-foreground text-sm">
          <Trans>Licenses are issued to your company. You can change these details later.</Trans>
        </p>
      </div>
      <form
        className="flex flex-col gap-4"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          setSubmitted(true);
          if (isNameMissing || isCompanyMissing) {
            document.getElementById(isNameMissing ? "name" : "company")?.focus();
            return;
          }
          save.mutate();
        }}
      >
        <Field label={t`Your name`} htmlFor="name" error={nameError ?? fieldMessageOf(save.error, "name")}>
          <Input
            id="name"
            name="name"
            autoComplete="name"
            required
            maxLength={MAX_LENGTH}
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </Field>
        <Field
          label={t`Company name`}
          htmlFor="company"
          error={companyError ?? fieldMessageOf(save.error, "companyName")}
        >
          <Input
            id="company"
            name="company"
            autoComplete="organization"
            required
            maxLength={MAX_LENGTH}
            value={companyName}
            onChange={(event) => setCompanyName(event.target.value)}
          />
        </Field>
        {save.isError && <FormError error={save.error} />}
        <Button type="submit" size="lg" isLoading={save.isPending}>
          <Trans>Continue</Trans>
        </Button>
      </form>
    </div>
  );
}
