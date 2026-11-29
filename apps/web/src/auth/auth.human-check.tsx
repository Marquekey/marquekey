import { Trans } from "@lingui/react/macro";
import { Button } from "@marquekey/ui/button.tsx";
import { useState } from "react";
import { Turnstile } from "../signup/signup.turnstile.tsx";

export function useHumanCheck(siteKey: string | null | undefined) {
  const [token, setToken] = useState("");
  const [round, setRound] = useState(0);
  const [hasFailed, setHasFailed] = useState(false);
  return {
    siteKey: siteKey ?? null,
    token,
    setToken,
    round,
    hasFailed,
    fail: () => setHasFailed(true),
    isReady: !siteKey || token !== "",
    proof: siteKey ? { turnstileToken: token } : {},
    renew: () => {
      setToken("");
      setHasFailed(false);
      setRound((current) => current + 1);
    },
  };
}

export function HumanCheck({ check }: { check: ReturnType<typeof useHumanCheck> }) {
  if (!check.siteKey) {
    return null;
  }
  return (
    <div className="flex flex-col gap-2">
      <Turnstile key={check.round} siteKey={check.siteKey} onToken={check.setToken} onError={check.fail} />
      {check.hasFailed && (
        <div
          role="alert"
          className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm"
        >
          <span>
            <Trans>The human check did not load. Check your connection and try again.</Trans>
          </span>
          <Button type="button" variant="link" size="inline" onClick={check.renew}>
            <Trans>Try again</Trans>
          </Button>
        </div>
      )}
    </div>
  );
}
