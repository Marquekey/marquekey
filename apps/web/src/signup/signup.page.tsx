import { Trans, useLingui } from "@lingui/react/macro";
import { ApiError, fieldMessageOf } from "@marquekey/ui/api-error.ts";
import { Button } from "@marquekey/ui/button.tsx";
import { Field, FormError, Input, Notice } from "@marquekey/ui/form.tsx";
import { LoadingOrError } from "@marquekey/ui/page-state.tsx";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useId, useState } from "react";
import { AuthCard } from "../auth/auth.forms.tsx";
import { HumanCheck, useHumanCheck } from "../auth/auth.human-check.tsx";
import { api } from "../infra/api.ts";
import { authOptionsQuery } from "../infra/session.ts";
import { SOCIAL_NAMES, startSocialSignIn } from "../infra/social.ts";
import { signupOptionsQuery } from "./signup.queries.ts";

export const route = "/signup";
export const access = "public";

const SECURITY_SETUP_NEXT = "/security-setup?next=%2Fonboarding";

function CheckYourEmail({ email, siteKey }: { email: string; siteKey: string }) {
  const human = useHumanCheck(siteKey);
  const resend = useMutation({
    mutationFn: () => api("POST", "/v1/cloud/signup/resend", { email, turnstileToken: human.token }),
    onSettled: human.renew,
  });
  const { t } = useLingui();
  return (
    <AuthCard
      title={t`Check your email`}
      description={t`We sent a link to ${email}. Open it and enter your password to finish creating your account.`}
    >
      <title>{t`Check your email`}</title>
      {resend.isSuccess && (
        <Notice>
          <Trans>A new link is on its way. The previous one no longer works.</Trans>
        </Notice>
      )}
      <div className="flex flex-col gap-3 border-t pt-5">
        <p className="text-muted-foreground text-sm">
          <Trans>No email after a few minutes? Check your spam folder, or send the link again.</Trans>
        </p>
        <HumanCheck check={human} />
        <FormError error={resend.error} />
        <Button
          type="button"
          variant="outline"
          isLoading={resend.isPending}
          disabled={!human.isReady}
          onClick={() => resend.mutate()}
        >
          <Trans>Send the link again</Trans>
        </Button>
      </div>
    </AuthCard>
  );
}

export function Page() {
  const { t, i18n } = useLingui();
  const options = useQuery(signupOptionsQuery);
  const authOptions = useQuery(authOptionsQuery);
  const siteKey = options.data?.turnstileSiteKey;
  const human = useHumanCheck(siteKey);
  const ids = { vendor: useId(), name: useId(), email: useId(), password: useId() };
  const [form, setForm] = useState({ vendorName: "", name: "", email: "", password: "" });
  const signUp = useMutation({
    mutationFn: () =>
      api<{ email: string }>("POST", "/v1/cloud/signup", {
        ...form,
        locale: i18n.locale,
        turnstileToken: human.token,
      }),
    onError: human.renew,
  });
  const social = useMutation({
    mutationFn: (provider: keyof typeof SOCIAL_NAMES) =>
      startSocialSignIn(provider, SECURITY_SETUP_NEXT, { vendorName: form.vendorName }),
  });
  const update = (key: keyof typeof form) => (event: { target: { value: string } }) =>
    setForm((current) => ({ ...current, [key]: event.target.value }));

  if (!options.data) {
    return options.error instanceof ApiError && options.error.status === 404 ? (
      <AuthCard
        title={t`Sign-up is closed`}
        description={t`This Marquekey does not take new accounts. Ask an owner of your company to invite you.`}
      >
        <title>{t`Create your account`}</title>
        <Link to="/login" className="text-link text-sm underline-offset-4 hover:underline">
          <Trans>Back to sign in</Trans>
        </Link>
      </AuthCard>
    ) : (
      <LoadingOrError error={options.error} />
    );
  }

  if (!options.data.isAvailable || !siteKey) {
    return (
      <AuthCard
        title={t`Sign-up is paused`}
        description={t`New accounts cannot be created right now. Try again in a while.`}
      >
        <title>{t`Create your account`}</title>
      </AuthCard>
    );
  }

  if (signUp.isSuccess) {
    return <CheckYourEmail email={signUp.data.email} siteKey={siteKey} />;
  }

  const minLength = options.data.credentialRules.minLength;
  return (
    <AuthCard
      title={t`Create your account`}
      description={t`Free on the Dev plan. You start in test mode with an example product and a test license.`}
    >
      <title>{t`Create your account`}</title>
      <form
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          signUp.mutate();
        }}
      >
        <Field
          label={t`Company name`}
          htmlFor={ids.vendor}
          error={fieldMessageOf(signUp.error, "vendorName")}
          hint={t`The name your customers know you by.`}
        >
          <Input
            id={ids.vendor}
            required
            maxLength={100}
            autoComplete="organization"
            value={form.vendorName}
            onChange={update("vendorName")}
          />
        </Field>
        <Field label={t`Your name`} htmlFor={ids.name} error={fieldMessageOf(signUp.error, "name")}>
          <Input
            id={ids.name}
            required
            maxLength={100}
            autoComplete="name"
            value={form.name}
            onChange={update("name")}
          />
        </Field>
        <Field label={t`Work email`} htmlFor={ids.email} error={fieldMessageOf(signUp.error, "email")}>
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
          error={fieldMessageOf(signUp.error, "password")}
          hint={t`At least ${minLength} characters.`}
        >
          <Input
            id={ids.password}
            type="password"
            required
            minLength={minLength}
            maxLength={128}
            autoComplete="new-password"
            value={form.password}
            onChange={update("password")}
          />
        </Field>
        <HumanCheck check={human} />
        <FormError error={signUp.error} />
        <Button type="submit" size="lg" isLoading={signUp.isPending} disabled={!human.isReady}>
          <Trans>Create account</Trans>
        </Button>
      </form>
      {(authOptions.data?.socialProviders.length ?? 0) > 0 && (
        <div className="flex flex-col gap-2 border-t pt-5">
          <p className="text-muted-foreground text-sm">
            <Trans>Or skip the password. The company name above is used if you filled it in.</Trans>
          </p>
          {authOptions.data?.socialProviders.map((provider) => (
            <Button
              key={provider}
              type="button"
              variant="outline"
              disabled={social.isPending}
              onClick={() => social.mutate(provider)}
            >
              <Trans>Continue with {SOCIAL_NAMES[provider]}</Trans>
            </Button>
          ))}
          <FormError error={social.error} />
        </div>
      )}
      <p className="text-muted-foreground text-sm">
        <Trans>
          Already have an account?{" "}
          <Link to="/login" className="text-link underline-offset-4 hover:underline">
            Sign in
          </Link>
        </Trans>
      </p>
    </AuthCard>
  );
}
