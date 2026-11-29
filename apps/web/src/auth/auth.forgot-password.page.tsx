import { Trans, useLingui } from "@lingui/react/macro";
import { authRequest, fieldMessageOf } from "@marquekey/ui/api-error.ts";
import { Button } from "@marquekey/ui/button.tsx";
import { Field, FormError, Input, Notice } from "@marquekey/ui/form.tsx";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useId, useState } from "react";
import { authOptionsQuery } from "../infra/session.ts";
import { AuthCard } from "./auth.forms.tsx";
import { HumanCheck, useHumanCheck } from "./auth.human-check.tsx";

export const route = "/forgot-password";
export const access = "public";

export function Page() {
  const { t } = useLingui();
  const emailId = useId();
  const [email, setEmail] = useState("");
  const options = useQuery(authOptionsQuery);
  const human = useHumanCheck(options.data?.turnstileSiteKey);
  const request = useMutation({
    mutationFn: () => authRequest("POST", "/request-password-reset", { email, ...human.proof }),
    onError: human.renew,
  });
  return (
    <AuthCard title={t`Reset your password`} description={t`We email you a link to choose a new password.`}>
      <title>{t`Reset your password`}</title>
      {request.isSuccess ? (
        <Notice>
          <Trans>If an account uses this email, the link is on its way. It works for 1 hour.</Trans>
        </Notice>
      ) : (
        <form
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            request.mutate();
          }}
        >
          <Field label={t`Email`} htmlFor={emailId} error={fieldMessageOf(request.error, "email")}>
            <Input
              id={emailId}
              type="email"
              required
              spellCheck={false}
              autoComplete="email"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
            />
          </Field>
          <HumanCheck check={human} />
          <FormError error={request.error} />
          <Button type="submit" size="lg" isLoading={request.isPending} disabled={!human.isReady}>
            <Trans>Send the link</Trans>
          </Button>
        </form>
      )}
      <Link to="/login" className="text-link text-sm underline-offset-4 hover:underline">
        <Trans>Back to sign in</Trans>
      </Link>
    </AuthCard>
  );
}
