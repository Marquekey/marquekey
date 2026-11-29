import { Trans, useLingui } from "@lingui/react/macro";
import { Button } from "@marquekey/ui/button.tsx";
import { cn } from "@marquekey/ui/class-names.ts";
import { FormError, Input, Notice } from "@marquekey/ui/form.tsx";
import { formatDateTime } from "@marquekey/ui/format.ts";
import { useMutation } from "@tanstack/react-query";
import { TerminalSquare } from "lucide-react";
import { type FormEvent, useId, useState } from "react";
import { api } from "../infra/api.ts";
import { useMode } from "../infra/mode.ts";
import { useReauth } from "../infra/reauth.tsx";
import { currentVendorOf, useMe } from "../infra/session.ts";
import { isCompleteUserCode, normalizeUserCode } from "./auth.cli-login.ts";

export const route = "/cli-login";

interface CliLogin {
  id: string;
  clientName: string;
  clientVersion: string;
  hostname: string;
  os: string;
  arch: string;
  approximateIp: string | null;
  isOtherIp: boolean;
  requestedMode: "test" | "live";
  requestedAt: string;
  expiresAt: string;
}

type Outcome = "approved" | "denied";

function ModeChip({ mode }: { mode: CliLogin["requestedMode"] }) {
  return (
    <span
      className={cn(
        "inline-flex items-center rounded-full px-2.5 py-0.5 font-medium text-xs",
        mode === "live" ? "bg-live-mode text-live-mode-foreground" : "bg-test-mode text-test-mode-foreground",
      )}
    >
      {mode === "live" ? <Trans>Test and live mode</Trans> : <Trans>Test mode only</Trans>}
    </span>
  );
}

function RequestDetails({ login }: { login: CliLogin }) {
  return (
    <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2.5 text-sm">
      <dt className="text-muted-foreground">
        <Trans>Client</Trans>
      </dt>
      <dd className="break-words" translate="no">
        {login.clientName} {login.clientVersion}
      </dd>
      <dt className="text-muted-foreground">
        <Trans>Computer</Trans>
      </dt>
      <dd className="break-words" translate="no">
        {login.hostname} ({login.os}/{login.arch})
      </dd>
      <dt className="text-muted-foreground">
        <Trans>IP address</Trans>
      </dt>
      <dd className="tabular-nums" translate="no">
        {login.approximateIp ?? "-"}
      </dd>
      <dt className="text-muted-foreground">
        <Trans>Requested</Trans>
      </dt>
      <dd className="tabular-nums">{formatDateTime(login.requestedAt)}</dd>
      <dt className="text-muted-foreground">
        <Trans>Expires</Trans>
      </dt>
      <dd className="tabular-nums">{formatDateTime(login.expiresAt)}</dd>
      <dt className="text-muted-foreground">
        <Trans>Access</Trans>
      </dt>
      <dd>
        <ModeChip mode={login.requestedMode} />
      </dd>
    </dl>
  );
}

function CodeForm({ onFound }: { onFound: (code: string, login: CliLogin) => void }) {
  const codeId = useId();
  const hintId = useId();
  const [code, setCode] = useState("");
  const lookup = useMutation({
    mutationFn: (userCode: string) => api<CliLogin>("POST", "/v1/cli-logins/lookup", { userCode }),
    onSuccess: (login, userCode) => onFound(userCode, login),
  });

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (isCompleteUserCode(code)) {
      lookup.mutate(code);
    }
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-4">
      <div className="flex flex-col gap-2">
        <label htmlFor={codeId} className="font-medium text-sm">
          <Trans>Code from your terminal</Trans>
        </label>
        <Input
          id={codeId}
          name="userCode"
          value={code}
          onChange={(event) => setCode(normalizeUserCode(event.target.value))}
          autoComplete="off"
          autoCapitalize="characters"
          autoCorrect="off"
          spellCheck={false}
          autoFocus
          inputMode="text"
          placeholder="BCDF-GHJK"
          aria-describedby={hintId}
          className="h-16 pointer-coarse:h-16 px-4 text-center font-mono font-semibold text-[1.75rem] uppercase tracking-[0.22em] placeholder:text-muted-foreground/40"
        />
        <p id={hintId} className="text-muted-foreground text-sm">
          <Trans>
            Run{" "}
            <code translate="no" className="font-mono text-foreground">
              marquekey login
            </code>{" "}
            and type the eight letters it shows.
          </Trans>
        </p>
      </div>
      <FormError error={lookup.error} />
      <Button type="submit" disabled={!isCompleteUserCode(code)} isLoading={lookup.isPending}>
        <Trans>Check the code</Trans>
      </Button>
    </form>
  );
}

export function Review({ code, login, onDone }: { code: string; login: CliLogin; onDone: (outcome: Outcome) => void }) {
  const me = useMe();
  const withReauth = useReauth();
  const vendor = currentVendorOf(me)?.name ?? "";
  const [mode] = useMode();
  const isBlockedByMode = currentVendorOf(me)?.resellerId != null && login.requestedMode === "live" && mode !== "live";
  const approve = useMutation({
    mutationFn: () => withReauth(() => api("POST", "/v1/cli-logins/approve", { userCode: code })),
    onSuccess: () => onDone("approved"),
  });
  const deny = useMutation({
    mutationFn: () => api("POST", "/v1/cli-logins/deny", { userCode: code }),
    onSuccess: () => onDone("denied"),
  });
  const isBusy = approve.isPending || deny.isPending;
  return (
    <div className="flex flex-col gap-5">
      <p className="text-center font-mono font-semibold text-[1.75rem] tracking-[0.22em]" translate="no">
        {code}
      </p>
      <RequestDetails login={login} />
      {login.isOtherIp && (
        <p role="alert" className="rounded-lg border border-warning/40 bg-warning/8 px-3.5 py-2.5 text-sm">
          <Trans>
            This request comes from another IP address than yours. Deny it unless you are sure you started it.
          </Trans>
        </p>
      )}
      <p className="text-pretty text-sm">
        {login.requestedMode === "live" ? (
          <Trans>
            The CLI will act as you in {vendor}, in test and live mode. You confirm it is you before approving.
          </Trans>
        ) : (
          <Trans>The CLI will act as you in {vendor}, in test mode only.</Trans>
        )}{" "}
        <strong className="font-medium">
          <Trans>Only approve if you started this from your terminal just now.</Trans>
        </strong>
      </p>
      {isBlockedByMode && (
        <Notice tone="warning">
          <Trans>
            A reseller approves a live request only from live mode. If your reseller works in live mode, switch the
            panel to live mode and open this page again. Otherwise run{" "}
            <code translate="no" className="font-mono">
              marquekey login
            </code>{" "}
            without the live option.
          </Trans>
        </Notice>
      )}
      <FormError error={approve.error ?? deny.error} />
      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button variant="outline" disabled={isBusy} isLoading={deny.isPending} onClick={() => deny.mutate()}>
          <Trans>Deny</Trans>
        </Button>
        {!isBlockedByMode && (
          <Button disabled={isBusy} isLoading={approve.isPending} onClick={() => approve.mutate()}>
            <Trans>Approve</Trans>
          </Button>
        )}
      </div>
    </div>
  );
}

export function Page() {
  const { t } = useLingui();
  const { email } = useMe().user;
  const [found, setFound] = useState<{ code: string; login: CliLogin } | null>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  return (
    <div className="mx-auto flex w-full max-w-md flex-col gap-6 py-4 sm:py-10">
      <title>{t`Sign in to the CLI`}</title>
      <div className="flex items-start gap-3">
        <span className="mt-0.5 flex size-10 shrink-0 items-center justify-center rounded-xl border bg-card shadow-[0_1px_0_rgb(0_0_0/0.03)]">
          <TerminalSquare aria-hidden="true" className="size-4.5 text-ring" />
        </span>
        <div className="min-w-0">
          <h1 className="text-balance font-semibold text-[28px] leading-tight tracking-[-0.03em]">
            {t`Sign in to the CLI`}
          </h1>
          <p className="mt-1 text-pretty text-muted-foreground text-sm">
            <Trans>Signed in as {email}.</Trans>
          </p>
        </div>
      </div>
      <section className="rounded-2xl border bg-card p-5 shadow-[0_1px_0_rgb(0_0_0/0.03)] sm:p-7">
        {outcome === "approved" && (
          <Notice>
            <Trans>Approved. Go back to your terminal; it finishes signing in by itself.</Trans>
          </Notice>
        )}
        {outcome === "denied" && (
          <Notice tone="warning">
            <Trans>Denied. The terminal that asked is not signed in.</Trans>
          </Notice>
        )}
        {outcome === null && found === null && <CodeForm onFound={(code, login) => setFound({ code, login })} />}
        {outcome === null && found !== null && <Review code={found.code} login={found.login} onDone={setOutcome} />}
      </section>
    </div>
  );
}
