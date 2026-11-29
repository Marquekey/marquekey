import { Trans } from "@lingui/react/macro";
import { Link } from "@tanstack/react-router";
import { LockKeyhole } from "lucide-react";
import type { ReactNode } from "react";
import { useAllows } from "./can.ts";
import { useMe } from "./session.ts";

function useHasSecondFactor(): boolean {
  return useMe().session.secondFactorAt !== null;
}

export function SecondFactorNotice() {
  return (
    <p
      role="status"
      className="flex items-start gap-2 border-b bg-warning/5 px-4 py-2 text-sm"
      data-testid="second-factor-notice"
    >
      <LockKeyhole aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
      <span>
        <Trans>
          Changes that reach live, like Billing, branding, domains, users, data and the address, need a passkey or an
          authenticator app.
        </Trans>{" "}
        <Link to="/security-setup" className="font-medium underline underline-offset-2">
          <Trans>Set up two-factor authentication</Trans>
        </Link>
      </span>
    </p>
  );
}

export function LiveWrites({ operation, children }: { operation?: string; children: ReactNode }) {
  const hasSecondFactor = useHasSecondFactor();
  const isAllowed = useAllows(operation ?? "");
  const isEnabled = operation === undefined ? hasSecondFactor : isAllowed;
  return (
    <fieldset disabled={!isEnabled} className="contents">
      {children}
    </fieldset>
  );
}
