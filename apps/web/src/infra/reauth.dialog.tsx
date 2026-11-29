import { Trans, useLingui } from "@lingui/react/macro";
import { fieldMessageOf } from "@marquekey/ui/api-error.ts";
import { Button } from "@marquekey/ui/button.tsx";
import { Dialog } from "@marquekey/ui/dialog.tsx";
import { Field, FormError, Input } from "@marquekey/ui/form.tsx";
import { sessionPasskeyProof } from "@marquekey/ui/passkeys.ts";
import { useQuery } from "@tanstack/react-query";
import { useId, useState } from "react";
import { startSso } from "../enterprise/sso/sso.queries.ts";
import { api } from "./api.ts";
import { authOptionsQuery, meQuery } from "./session.ts";

export function ReauthDialog({
  open,
  isPasswordOnly,
  onDone,
  onCancel,
}: {
  open: boolean;
  isPasswordOnly: boolean;
  onDone: (password?: string) => void;
  onCancel: () => void;
}) {
  const { t } = useLingui();
  return (
    <Dialog
      open={open}
      onClose={onCancel}
      title={t`Confirm it is you`}
      description={t`This action changes credentials or live data, so it needs a recent sign-in.`}
    >
      <ReauthForm isPasswordOnly={isPasswordOnly} onDone={onDone} />
    </Dialog>
  );
}

function ReauthForm({ isPasswordOnly, onDone }: { isPasswordOnly: boolean; onDone: (password?: string) => void }) {
  const { t } = useLingui();
  const me = useQuery(meQuery);
  const options = useQuery(authOptionsQuery);
  const passwordId = useId();
  const [password, setPassword] = useState("");
  const [error, setError] = useState<unknown>(null);
  const [isPending, setIsPending] = useState(false);
  const hasPassword = Boolean(me.data?.user.emailLogin);
  const asksOnlyPassword = isPasswordOnly && hasPassword;
  const canUsePasskey = !asksOnlyPassword && Boolean(me.data?.user.hasPasskey && options.data?.passkeysEnabled);
  const ssoConnectionId = asksOnlyPassword ? null : (me.data?.session.ssoConnectionId ?? null);

  async function confirm(proof: () => Promise<unknown>, usedPassword?: string) {
    setIsPending(true);
    setError(null);
    try {
      await api("POST", "/v1/sessions/reauthenticate", await proof());
      setPassword("");
      onDone(usedPassword);
    } catch (caught) {
      setError(caught);
    } finally {
      setIsPending(false);
    }
  }

  async function confirmWithSso(connectionId: string) {
    setIsPending(true);
    setError(null);
    try {
      await startSso(connectionId, "reauth", `${window.location.pathname}${window.location.search}`);
    } catch (caught) {
      setError(caught);
      setIsPending(false);
    }
  }

  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        void confirm(async () => ({ password }), password);
      }}
    >
      {me.data?.user.emailLogin && (
        <Field label={t`Password`} htmlFor={passwordId} error={fieldMessageOf(error, "password")}>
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
      {!me.data?.user.emailLogin && !canUsePasskey && !ssoConnectionId && (
        <p className="text-pretty text-muted-foreground text-sm">
          <Trans>
            Your account has no password or passkey to confirm with. Sign out and sign in again, then retry.
          </Trans>
        </p>
      )}
      <FormError error={error} />
      <div className="flex flex-wrap justify-end gap-2">
        {ssoConnectionId && (
          <Button
            type="button"
            variant={me.data?.user.emailLogin ? "outline" : "default"}
            disabled={isPending}
            onClick={() => void confirmWithSso(ssoConnectionId)}
          >
            <Trans>Confirm with SSO</Trans>
          </Button>
        )}
        {canUsePasskey && (
          <Button
            type="button"
            variant="outline"
            disabled={isPending}
            onClick={() => void confirm(sessionPasskeyProof)}
          >
            <Trans>Use a passkey</Trans>
          </Button>
        )}
        {me.data?.user.emailLogin && (
          <Button type="submit" isLoading={isPending}>
            <Trans>Confirm</Trans>
          </Button>
        )}
      </div>
    </form>
  );
}
