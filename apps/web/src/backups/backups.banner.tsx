import { Trans } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { recoveryKeyQuery } from "./backups.queries.ts";

export function RecoveryKeyBanner() {
  const key = useQuery(recoveryKeyQuery);
  if (!key.data || key.data.fingerprint) {
    return null;
  }
  return (
    <p role="status" className="border-warning/40 border-b bg-warning/8 px-4 py-2 text-center text-sm">
      <Trans>
        This instance has no recovery key, so it does not back up.{" "}
        <Link to="/organization/backups" className="font-medium underline underline-offset-2">
          Create the recovery key
        </Link>
      </Trans>
    </p>
  );
}
