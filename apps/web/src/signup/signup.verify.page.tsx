import { Trans, useLingui } from "@lingui/react/macro";
import { authRequest, fieldMessageOf } from "@marquekey/ui/api-error.ts";
import { Button } from "@marquekey/ui/button.tsx";
import { Field, FormError, Input } from "@marquekey/ui/form.tsx";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { useId, useState } from "react";
import { AuthCard } from "../auth/auth.forms.tsx";
import { HumanCheck, useHumanCheck } from "../auth/auth.human-check.tsx";
import { api } from "../infra/api.ts";
import { authOptionsQuery } from "../infra/session.ts";

export const route = "/verify-email";
export const access = "public";

const SECURITY_SETUP_PATH = "/security-setup";

export function Page() {
  const { t } = useLingui();
  const search = useSearch({ strict: false }) as { token?: string };
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const passwordId = useId();
  const [password, setPassword] = useState("");
  const options = useQuery(authOptionsQuery);
  const human = useHumanCheck(options.data?.turnstileSiteKey);
  const verify = useMutation({
    mutationFn: async () => {
      const verified = await api<{ email: string }>("POST", "/v1/cloud/signup/verify", {
        token: search.token ?? "",
        password,
      });
      const signedIn = await authRequest("POST", "/sign-in/email", {
        email: verified.email,
        password,
        ...human.proof,
      }).then(
        () => true,
        () => false,
      );
      if (!signedIn) {
        await navigate({ to: "/login", search: { next: SECURITY_SETUP_PATH, error: "email_confirmed" } });
        return;
      }
      await queryClient.invalidateQueries();
      await navigate({ to: SECURITY_SETUP_PATH, search: { next: "/onboarding" } });
    },
    onError: human.renew,
  });
  return (
    <AuthCard
      title={t`Confirm your email`}
      description={t`Enter the password you chose when you signed up. We then set up your company and sign you in.`}
    >
      <title>{t`Confirm your email`}</title>
      <form
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          verify.mutate();
        }}
      >
        <Field label={t`Password`} htmlFor={passwordId} error={fieldMessageOf(verify.error, "password")}>
          <Input
            id={passwordId}
            type="password"
            required
            autoFocus
            autoComplete="current-password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
          />
        </Field>
        <HumanCheck check={human} />
        <FormError error={verify.error} />
        <Button type="submit" size="lg" isLoading={verify.isPending} disabled={!(search.token && human.isReady)}>
          <Trans>Confirm and continue</Trans>
        </Button>
        {!search.token && (
          <p role="alert" className="text-destructive text-sm">
            <Trans>This page needs the link from the email. Open the full link we sent you.</Trans>
          </p>
        )}
      </form>
      <Link to="/signup" className="text-link text-sm underline-offset-4 hover:underline">
        <Trans>Link expired? Sign up again to get a new one</Trans>
      </Link>
    </AuthCard>
  );
}
