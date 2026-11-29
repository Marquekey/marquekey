import { Trans, useLingui } from "@lingui/react/macro";
import { Link, useSearch } from "@tanstack/react-router";
import { AuthCard } from "../../auth/auth.forms.tsx";
import { ssoErrorMessage } from "./sso.queries.ts";

export const route = "/sso/error";
export const access = "public";

export function Page() {
  const { t, i18n } = useLingui();
  const search = useSearch({ strict: false }) as { error?: string };
  return (
    <AuthCard title={t`SSO sign-in did not finish`}>
      <title>{t`SSO sign-in did not finish`}</title>
      <p role="alert" className="text-destructive text-sm">
        {i18n._(ssoErrorMessage(search.error))}
      </p>
      <div className="flex flex-col gap-2 text-center text-sm">
        <Link to="/sso" className="text-link underline-offset-4 hover:underline">
          <Trans>Try SSO again</Trans>
        </Link>
        <Link to="/login" className="text-link underline-offset-4 hover:underline">
          <Trans>Sign in with your email and password</Trans>
        </Link>
      </div>
    </AuthCard>
  );
}
