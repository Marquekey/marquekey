import { Trans, useLingui } from "@lingui/react/macro";
import { authRequest } from "@marquekey/ui/api-error.ts";
import { Badge } from "@marquekey/ui/badge.tsx";
import { Button } from "@marquekey/ui/button.tsx";
import { ConfirmButton } from "@marquekey/ui/confirm-dialog.tsx";
import { CopyButton } from "@marquekey/ui/copy-button.tsx";
import { Field, FormError, Input, Notice } from "@marquekey/ui/form.tsx";
import { FormSection } from "@marquekey/ui/form-section.tsx";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useState } from "react";
import { useReauth } from "../infra/reauth.tsx";
import { SecretShownOnce } from "../infra/secret-shown-once.tsx";
import { useMe } from "../infra/session.ts";

interface Enrollment {
  totpURI: string;
  backupCodes: string[];
}

function QrCode({ value, label }: { value: string; label: string }) {
  const [svg, setSvg] = useState("");
  useEffect(() => {
    let isCurrent = true;
    void import("uqr").then(({ renderSVG }) => {
      if (isCurrent) {
        setSvg(renderSVG(value));
      }
    });
    return () => {
      isCurrent = false;
    };
  }, [value]);
  return (
    <div
      role="img"
      aria-label={label}
      className="size-40 shrink-0 rounded-lg border bg-white p-2 [&_svg]:size-full"
      // biome-ignore lint/security/noDangerouslySetInnerHtml: uqr renders a static SVG from the TOTP URI the API returned
      dangerouslySetInnerHTML={{ __html: svg }}
    />
  );
}

export function TwoFactorSection() {
  const { t } = useLingui();
  const me = useMe();
  const withReauth = useReauth();
  const queryClient = useQueryClient();
  const passwordId = useId();
  const codeId = useId();
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [enrollment, setEnrollment] = useState<Enrollment | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [isPending, setIsPending] = useState(false);
  const [isDone, setIsDone] = useState(false);
  const [newCodes, setNewCodes] = useState<string[] | null>(null);
  const [isTurnedOff, setIsTurnedOff] = useState(false);
  const regenerate = useMutation({
    mutationFn: () =>
      withReauth(
        (proof) =>
          authRequest<{ backupCodes: string[] }>(
            "POST",
            "/two-factor/generate-backup-codes",
            me.user.emailLogin ? { password: proof ?? "" } : {},
          ),
        { needsPassword: true },
      ),
    onSuccess: (result) => setNewCodes(result.backupCodes),
  });
  const disable = useMutation({
    mutationFn: () =>
      withReauth(
        (proof) => authRequest("POST", "/two-factor/disable", me.user.emailLogin ? { password: proof ?? "" } : {}),
        { needsPassword: true },
      ),
    onSuccess: async () => {
      setNewCodes(null);
      setIsTurnedOff(true);
      await queryClient.invalidateQueries();
    },
  });

  async function run(action: () => Promise<void>) {
    setIsPending(true);
    setError(null);
    try {
      await action();
    } catch (caught) {
      setError(caught);
    } finally {
      setIsPending(false);
    }
  }

  const start = () =>
    run(async () => {
      setEnrollment(
        await withReauth(() =>
          authRequest<Enrollment>("POST", "/two-factor/enable", me.user.emailLogin ? { password } : {}),
        ),
      );
      setPassword("");
    });

  const confirm = () =>
    run(async () => {
      await authRequest("POST", "/two-factor/verify-totp", { code: code.trim() });
      setEnrollment(null);
      setIsDone(true);
      await queryClient.invalidateQueries();
    });

  const secret = enrollment ? (new URL(enrollment.totpURI).searchParams.get("secret") ?? "") : "";

  return (
    <FormSection
      title={t`Authenticator app`}
      description={t`A 6-digit code from an app like 1Password, Authy or Google Authenticator. The dashboard needs it or a passkey.`}
    >
      <div className="flex flex-col gap-4 rounded-xl border bg-card p-5">
        {me.user.twoFactorEnabled && !enrollment ? (
          <p className="flex items-center gap-2 text-sm">
            <Badge tone="success" hasGlyph>
              <Trans>On</Trans>
            </Badge>
            <Trans>Sign-ins with a password ask for a code from your app.</Trans>
          </p>
        ) : null}
        {me.user.twoFactorEnabled && !enrollment && (
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              variant="outline"
              isLoading={regenerate.isPending}
              onClick={() => regenerate.mutate()}
            >
              <Trans>Regenerate recovery codes</Trans>
            </Button>
            <ConfirmButton
              variant="outline"
              isLoading={disable.isPending}
              disabled={!me.user.hasPasskey}
              aria-describedby={me.user.hasPasskey ? undefined : `${codeId}-turn-off-reason`}
              title={t`Turn off the authenticator app?`}
              description={t`Sign-ins then ask for your passkey as the second factor, and the recovery codes stop working.`}
              confirmLabel={t`Turn off the app`}
              onConfirm={() => disable.mutate()}
            >
              <Trans>Turn off</Trans>
            </ConfirmButton>
          </div>
        )}
        {me.user.twoFactorEnabled && !enrollment && !me.user.hasPasskey && (
          <p id={`${codeId}-turn-off-reason`} className="text-muted-foreground text-xs">
            <Trans>To turn off the app, add a passkey first: the dashboard needs a second factor.</Trans>
          </p>
        )}
        {newCodes && (
          <div className="flex flex-col gap-3">
            <SecretShownOnce
              label={t`Recovery codes`}
              value={newCodes.join("\n")}
              description={t`The old codes stopped working. Save the new ones somewhere safe. They are shown only now.`}
            />
            <Button type="button" className="self-start" onClick={() => setNewCodes(null)}>
              <Trans>Done</Trans>
            </Button>
          </div>
        )}
        {isTurnedOff && !me.user.twoFactorEnabled && (
          <Notice>
            <Trans>The authenticator app is off. Your passkey is now the second factor.</Trans>
          </Notice>
        )}
        {isDone && (
          <Notice>
            <Trans>The authenticator app is on. Other sessions of your account were signed out.</Trans>
          </Notice>
        )}
        {!me.user.twoFactorEnabled && !enrollment && (
          <form
            className="flex flex-col gap-3 sm:flex-row sm:items-end"
            onSubmit={(event) => {
              event.preventDefault();
              void start();
            }}
          >
            <div className="flex-1">
              {me.user.emailLogin && (
                <Field label={t`Your password`} htmlFor={passwordId}>
                  <Input
                    id={passwordId}
                    type="password"
                    autoComplete="current-password"
                    required
                    value={password}
                    onChange={(event) => setPassword(event.target.value)}
                  />
                </Field>
              )}
            </div>
            <Button type="submit" isLoading={isPending}>
              <Trans>Set up the app</Trans>
            </Button>
          </form>
        )}
        {enrollment && (
          <div className="flex flex-col gap-5">
            <div className="flex flex-col gap-4 sm:flex-row sm:items-start">
              <QrCode value={enrollment.totpURI} label={t`QR code to add Marquekey to your authenticator app`} />
              <div className="flex min-w-0 flex-col gap-2 text-sm">
                <p className="text-pretty">
                  <Trans>Scan the code with your app, or enter this key by hand:</Trans>
                </p>
                <div className="flex items-center gap-2 rounded-lg border py-1 pr-1 pl-3">
                  <code translate="no" className="min-w-0 flex-1 break-all font-mono text-xs">
                    {secret}
                  </code>
                  <CopyButton value={secret} label={t`Copy the key`} />
                </div>
              </div>
            </div>
            <SecretShownOnce
              label={t`Recovery codes`}
              value={enrollment.backupCodes.join("\n")}
              description={t`Save them somewhere safe. Each one signs you in once if you lose the app. They are shown only now.`}
            />
            <form
              className="flex flex-col gap-3 sm:flex-row sm:items-end"
              onSubmit={(event) => {
                event.preventDefault();
                void confirm();
              }}
            >
              <div className="flex-1">
                <Field label={t`Code from the app`} htmlFor={codeId}>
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
              </div>
              <Button type="submit" isLoading={isPending}>
                <Trans>Turn on</Trans>
              </Button>
            </form>
          </div>
        )}
        <FormError error={error ?? regenerate.error ?? disable.error} />
      </div>
    </FormSection>
  );
}
