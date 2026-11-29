import { Trans, useLingui } from "@lingui/react/macro";
import { authRequest, fieldMessageOf } from "@marquekey/ui/api-error.ts";
import { Button } from "@marquekey/ui/button.tsx";
import { Field, FormError, Input, Notice } from "@marquekey/ui/form.tsx";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link, useSearch } from "@tanstack/react-router";
import { useId, useState } from "react";
import { authOptionsQuery } from "../infra/session.ts";
import { AuthCard } from "./auth.forms.tsx";

export const route = "/reset-password";
export const access = "public";

const MAX_PASSWORD_LENGTH = 128;

export function Page() {
  const { t } = useLingui();
  const search = useSearch({ strict: false }) as { token?: string };
  const options = useQuery(authOptionsQuery);
  const passwordId = useId();
  const [password, setPassword] = useState("");
  const minLength = options.data?.credentialRules.minLength ?? 12;
  const [tooLong, setTooLong] = useState(false);
  const reset = useMutation({
    mutationFn: () => authRequest("POST", "/reset-password", { token: search.token ?? "", newPassword: password }),
  });
  const rejected = fieldMessageOf(reset.error, "newPassword");
  const maxLength = MAX_PASSWORD_LENGTH;
  const tooLongMessage = t`Use at most ${maxLength} characters.`;
  const fieldError = tooLong ? tooLongMessage : rejected;
  return (
    <AuthCard title={t`Choose a new password`} description={t`Every session of your account ends when you save it.`}>
      <title>{t`Choose a new password`}</title>
      {reset.isSuccess ? (
        <Notice>
          <Trans>Your password changed. Sign in with the new one.</Trans>
        </Notice>
      ) : (
        <form
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (password.length > MAX_PASSWORD_LENGTH) {
              setTooLong(true);
              return;
            }
            setTooLong(false);
            reset.mutate();
          }}
        >
          <Field
            label={t`New password`}
            htmlFor={passwordId}
            hint={t`At least ${minLength} characters.`}
            error={fieldError}
          >
            <Input
              id={passwordId}
              type="password"
              required
              minLength={minLength}
              autoComplete="new-password"
              value={password}
              onChange={(event) => {
                setPassword(event.target.value);
                setTooLong(false);
              }}
            />
          </Field>
          {rejected === undefined && <FormError error={reset.error} />}
          {!search.token && (
            <p role="alert" className="rounded-lg border border-warning/40 bg-warning/8 px-3.5 py-2.5 text-sm">
              <Trans>
                This page needs the link from the password reset email. Request a new one from{" "}
                <Link to="/forgot-password" className="underline underline-offset-4">
                  Forgot your password?
                </Link>
              </Trans>
            </p>
          )}
          <Button type="submit" size="lg" isLoading={reset.isPending} disabled={!search.token}>
            <Trans>Save the new password</Trans>
          </Button>
        </form>
      )}
      <Link to="/login" className="text-link text-sm underline-offset-4 hover:underline">
        <Trans>Back to sign in</Trans>
      </Link>
    </AuthCard>
  );
}
