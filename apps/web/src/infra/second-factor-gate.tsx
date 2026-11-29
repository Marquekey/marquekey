import { Trans, useLingui } from "@lingui/react/macro";
import { ApiError } from "@marquekey/ui/api-error.ts";
import { Button } from "@marquekey/ui/button.tsx";
import { Field, FormError, Input } from "@marquekey/ui/form.tsx";
import { sessionPasskeyProof } from "@marquekey/ui/passkeys.ts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ShieldCheck } from "lucide-react";
import { useId, useState } from "react";
import { SecondFactorSetup } from "../auth/auth.second-factor-setup.tsx";
import { api } from "./api.ts";
import { authOptionsQuery } from "./session.ts";

export interface SecondFactors {
  totp: boolean;
  passkey: boolean;
}

export function secondFactorsOf(error: unknown): SecondFactors | null {
  if (!(error instanceof ApiError) || error.code !== "second_factor_required") {
    return null;
  }
  const factors = error.problem.secondFactors as Partial<SecondFactors> | undefined;
  return { totp: factors?.totp === true, passkey: factors?.passkey === true };
}

export function SecondFactorGate({ factors }: { factors: SecondFactors }) {
  const { t } = useLingui();
  const options = useQuery(authOptionsQuery);
  const queryClient = useQueryClient();
  const codeId = useId();
  const [code, setCode] = useState("");
  const [error, setError] = useState<unknown>(null);
  const [isPending, setIsPending] = useState(false);
  const hasCode = factors.totp;
  const canUsePasskey = factors.passkey && Boolean(options.data?.passkeysEnabled);
  const canStepUp = hasCode || canUsePasskey;

  async function verify(proof: () => Promise<unknown>) {
    setIsPending(true);
    setError(null);
    try {
      await api("POST", "/v1/sessions/second-factor", await proof());
      await queryClient.invalidateQueries();
    } catch (caught) {
      setError(caught);
    } finally {
      setIsPending(false);
    }
  }

  if (!factors.totp && !factors.passkey) {
    return <SecondFactorSetup />;
  }

  return (
    <section
      aria-labelledby={`${codeId}-title`}
      className="mx-auto mt-10 flex w-full max-w-md flex-col gap-4 rounded-2xl border bg-card p-6 sm:p-8"
    >
      <span className="flex size-11 items-center justify-center rounded-full border border-ring/30 bg-ring/10">
        <ShieldCheck aria-hidden="true" className="size-5 text-ring" />
      </span>
      <div>
        <h1 id={`${codeId}-title`} className="text-balance font-semibold text-xl tracking-[-0.02em]">
          <Trans>Verify your second factor</Trans>
        </h1>
        <p className="mt-1 text-pretty text-muted-foreground text-sm">
          {canStepUp ? (
            <Trans>Every dashboard session needs a second factor before it opens your vendor data.</Trans>
          ) : (
            <Trans>
              The dashboard needs a second factor. Set up an authenticator app or a passkey in your profile, then come
              back.
            </Trans>
          )}
        </p>
      </div>
      {hasCode && (
        <form
          className="flex flex-col gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            void verify(async () => ({ code: code.trim() }));
          }}
        >
          <Field label={t`Code from your authenticator app`} htmlFor={codeId}>
            <Input
              id={codeId}
              inputMode="numeric"
              autoComplete="one-time-code"
              pattern="[0-9]{6}"
              maxLength={6}
              required
              spellCheck={false}
              value={code}
              onChange={(event) => setCode(event.target.value)}
            />
          </Field>
          <Button type="submit" isLoading={isPending}>
            <Trans>Verify</Trans>
          </Button>
        </form>
      )}
      {canUsePasskey && (
        <Button type="button" variant="outline" disabled={isPending} onClick={() => void verify(sessionPasskeyProof)}>
          <Trans>Verify with a passkey</Trans>
        </Button>
      )}
      {!canStepUp && (
        <Link to="/profile" className="font-medium text-link text-sm underline-offset-4 hover:underline">
          <Trans>Set up two-factor authentication</Trans>
        </Link>
      )}
      <FormError error={error} />
    </section>
  );
}
