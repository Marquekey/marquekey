import { Trans, useLingui } from "@lingui/react/macro";
import { authRequest, fieldMessageOf } from "@marquekey/ui/api-error.ts";
import { Button } from "@marquekey/ui/button.tsx";
import { Field, FormError, Input } from "@marquekey/ui/form.tsx";
import { assertPasskey } from "@marquekey/ui/passkeys.ts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { KeyRound } from "lucide-react";
import { useId, useState } from "react";
import { ssoLoginPathOf } from "../enterprise/sso/sso.queries.ts";
import { goTo } from "../infra/go-to.ts";
import { authOptionsQuery, setupStatusQuery } from "../infra/session.ts";
import { SOCIAL_NAMES, startSocialSignIn } from "../infra/social.ts";
import { signupOptionsQuery } from "../signup/signup.queries.ts";
import { AuthCard, safeNext } from "./auth.forms.tsx";
import { HumanCheck, useHumanCheck } from "./auth.human-check.tsx";

export const route = "/login";
export const access = "public";

type Step = "password" | "code" | "recovery";

export function Page() {
  const { t } = useLingui();
  const search = useSearch({ strict: false }) as { next?: string; error?: string };
  const next = safeNext(search.next);
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const options = useQuery(authOptionsQuery);
  const setup = useQuery(setupStatusQuery);
  const signup = useQuery(signupOptionsQuery);
  const human = useHumanCheck(options.data?.turnstileSiteKey);
  const emailId = useId();
  const passwordId = useId();
  const codeId = useId();
  const [step, setStep] = useState<Step>("password");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [error, setError] = useState<unknown>(null);
  const [isPending, setIsPending] = useState(false);

  async function run(action: () => Promise<void>) {
    setIsPending(true);
    setError(null);
    try {
      await action();
    } catch (caught) {
      const ssoLoginPath = ssoLoginPathOf(caught);
      if (ssoLoginPath) {
        goTo(ssoLoginPath);
        return;
      }
      setError(caught);
    } finally {
      setIsPending(false);
    }
  }

  async function finish() {
    await queryClient.invalidateQueries();
    await navigate({ to: next });
  }

  async function signInWithPassword() {
    const result = await authRequest<{ twoFactorRedirect?: boolean }>("POST", "/sign-in/email", {
      email,
      password,
      ...human.proof,
    }).finally(human.renew);
    if (result.twoFactorRedirect) {
      setStep("code");
      return;
    }
    await finish();
  }

  async function verifyCode() {
    const path = step === "recovery" ? "/two-factor/verify-backup-code" : "/two-factor/verify-totp";
    await authRequest("POST", path, { code: code.trim() });
    await finish();
  }

  async function signInWithPasskey() {
    const options = await authRequest<PublicKeyCredentialRequestOptionsJSON>(
      "GET",
      "/passkey/generate-authenticate-options",
    );
    await authRequest("POST", "/passkey/verify-authentication", { response: await assertPasskey(options) });
    await finish();
  }

  if (setup.data?.isRequired) {
    return (
      <AuthCard
        title={t`This instance is not set up yet`}
        description={t`Open the setup link that the installer printed on the server, or generate a new one with marquekey-admin setup-link.`}
      >
        <title>{t`Set up Marquekey`}</title>
      </AuthCard>
    );
  }

  if (step !== "password") {
    return (
      <AuthCard
        title={t`Two-factor authentication`}
        description={
          step === "code"
            ? t`Enter the 6-digit code from your authenticator app.`
            : t`Enter one of the recovery codes you saved. Each one works once.`
        }
      >
        <title>{t`Sign in to Marquekey`}</title>
        <form
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            void run(verifyCode);
          }}
        >
          <Field
            label={step === "code" ? t`Authentication code` : t`Recovery code`}
            htmlFor={codeId}
            error={fieldMessageOf(error, "code")}
          >
            <Input
              id={codeId}
              autoFocus
              required
              spellCheck={false}
              autoComplete="one-time-code"
              inputMode={step === "code" ? "numeric" : "text"}
              value={code}
              onChange={(event) => setCode(event.target.value)}
            />
          </Field>
          <FormError error={error} />
          <Button type="submit" size="lg" isLoading={isPending}>
            <Trans>Verify and sign in</Trans>
          </Button>
          <Button
            type="button"
            variant="link"
            size="inline"
            className="self-start"
            onClick={() => {
              setCode("");
              setStep(step === "code" ? "recovery" : "code");
            }}
          >
            {step === "code" ? <Trans>Use a recovery code</Trans> : <Trans>Use the authenticator app</Trans>}
          </Button>
        </form>
      </AuthCard>
    );
  }

  return (
    <AuthCard title={t`Sign in`} description={t`Use the account your team invited you with.`}>
      <title>{t`Sign in to Marquekey`}</title>
      <form
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          void run(signInWithPassword);
        }}
      >
        <Field label={t`Email`} htmlFor={emailId} error={fieldMessageOf(error, "email")}>
          <Input
            id={emailId}
            type="email"
            autoComplete="username webauthn"
            spellCheck={false}
            required
            value={email}
            onChange={(event) => setEmail(event.target.value)}
          />
        </Field>
        <Field
          label={t`Password`}
          htmlFor={passwordId}
          error={fieldMessageOf(error, "password")}
          hint={
            <Link to="/forgot-password" className="text-link underline-offset-4 hover:underline">
              <Trans>Forgot your password?</Trans>
            </Link>
          }
        >
          <Input
            id={passwordId}
            type="password"
            autoComplete="current-password"
            required
            value={password}
            onChange={(event) => setPassword(event.target.value)}
          />
        </Field>
        {search.error === "email_not_verified" && (
          <p role="alert" className="text-destructive text-sm">
            <Trans>Your Google or GitHub email is not verified. Verify it with them and try again.</Trans>
          </p>
        )}
        {search.error === "email_confirmed" && (
          <p role="status" className="text-sm">
            <Trans>Your email is confirmed. Sign in to finish setting up your account.</Trans>
          </p>
        )}
        {search.error === "signup_closed" && (
          <p role="alert" className="text-destructive text-sm">
            <Trans>There is no account for that email, and this Marquekey does not take new sign-ups.</Trans>
          </p>
        )}
        <HumanCheck check={human} />
        <FormError error={error} />
        <Button type="submit" size="lg" isLoading={isPending} disabled={!human.isReady}>
          <Trans>Sign in</Trans>
        </Button>
      </form>
      {(options.data?.passkeysEnabled || (options.data?.socialProviders.length ?? 0) > 0) && (
        <div className="flex flex-col gap-2 border-t pt-5">
          {options.data?.passkeysEnabled && (
            <Button type="button" variant="outline" disabled={isPending} onClick={() => void run(signInWithPasskey)}>
              <KeyRound aria-hidden="true" />
              <Trans>Sign in with a passkey</Trans>
            </Button>
          )}
          {options.data?.socialProviders.map((provider) => (
            <Button
              key={provider}
              type="button"
              variant="outline"
              disabled={isPending}
              onClick={() => void run(() => startSocialSignIn(provider, next))}
            >
              <Trans>Continue with {SOCIAL_NAMES[provider]}</Trans>
            </Button>
          ))}
        </div>
      )}
      <Link to="/sso" search={{ next }} className="text-center text-link text-sm underline-offset-4 hover:underline">
        <Trans>Sign in with SSO</Trans>
      </Link>
      {signup.data?.isAvailable && (
        <p className="text-muted-foreground text-sm">
          <Trans>
            New to Marquekey?{" "}
            <Link to="/signup" className="text-link underline-offset-4 hover:underline">
              Create an account
            </Link>
          </Trans>
        </p>
      )}
    </AuthCard>
  );
}
