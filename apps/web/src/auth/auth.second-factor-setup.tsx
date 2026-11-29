import { Trans } from "@lingui/react/macro";
import { Button } from "@marquekey/ui/button.tsx";
import { FormError } from "@marquekey/ui/form.tsx";
import { useQuery } from "@tanstack/react-query";
import { KeyRound, ShieldCheck } from "lucide-react";
import { useId } from "react";
import { authOptionsQuery, meQuery } from "../infra/session.ts";
import { TwoFactorSection } from "../profile/profile.two-factor.tsx";
import { useAddPasskey } from "./auth.add-passkey.ts";

export function SecondFactorSetup({ onSkip }: { onSkip?: () => void }) {
  const titleId = useId();
  const options = useQuery(authOptionsQuery);
  const isDeferrable = useQuery(meQuery).data?.session.isSecondFactorDeferred === true;
  const addPasskey = useAddPasskey();
  return (
    <section
      aria-labelledby={titleId}
      className="mx-auto mt-10 flex w-full max-w-xl flex-col gap-5 rounded-2xl border bg-card p-6 sm:p-8"
    >
      <span className="flex size-11 items-center justify-center rounded-full border border-ring/30 bg-ring/10">
        <ShieldCheck aria-hidden="true" className="size-5 text-ring" />
      </span>
      <div>
        <h1 id={titleId} className="text-balance font-semibold text-xl tracking-[-0.02em]">
          <Trans>Protect your account before going live</Trans>
        </h1>
        <p className="mt-1 text-pretty text-muted-foreground text-sm">
          {isDeferrable ? (
            <Trans>
              Test mode works without it. To create live licenses, connect live payments, make live API keys, or change
              Billing, branding, domains, users, data and the address, add a passkey or an authenticator app.
            </Trans>
          ) : (
            <Trans>Add a passkey or an authenticator app to continue.</Trans>
          )}
        </p>
      </div>
      {options.data?.passkeysEnabled && (
        <div className="flex flex-col gap-2">
          <Button type="button" size="lg" isLoading={addPasskey.isPending} onClick={() => addPasskey.mutate()}>
            <KeyRound aria-hidden="true" />
            <Trans>Add a passkey</Trans>
          </Button>
          <p className="text-muted-foreground text-xs">
            <Trans>One click with your fingerprint, face or security key.</Trans>
          </p>
          <FormError error={addPasskey.error} />
        </div>
      )}
      <TwoFactorSection />
      {onSkip && isDeferrable && (
        <Button type="button" variant="link" size="inline" className="self-start" onClick={onSkip}>
          <Trans>Do it later and continue in test mode</Trans>
        </Button>
      )}
    </section>
  );
}
