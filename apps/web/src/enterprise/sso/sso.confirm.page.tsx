import { Trans, useLingui } from "@lingui/react/macro";
import { ApiError, authRequest } from "@marquekey/ui/api-error.ts";
import { Button } from "@marquekey/ui/button.tsx";
import { FormError } from "@marquekey/ui/form.tsx";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link, useSearch } from "@tanstack/react-router";
import { AuthCard } from "../../auth/auth.forms.tsx";
import { goTo } from "../../infra/go-to.ts";
import { meQuery } from "../../infra/session.ts";
import { ssoErrorMessage } from "./sso.queries.ts";

export const route = "/sso/confirm";
export const access = "public";

export function Page() {
  const { t, i18n } = useLingui();
  const search = useSearch({ strict: false }) as { request?: string };
  const me = useQuery(meQuery);
  const complete = useMutation({
    mutationFn: () =>
      authRequest<{ redirectTo: string }>("POST", `/sso/complete/${encodeURIComponent(search.request ?? "")}`, {}),
    onSuccess: (result) => goTo(result.redirectTo),
  });
  const error = complete.error instanceof ApiError ? i18n._(ssoErrorMessage(complete.error.code)) : complete.error;
  return (
    <AuthCard
      title={t`Switch account?`}
      description={
        me.data
          ? t`You are signed in as ${me.data.user.email}. Continuing signs you out of that account and in with SSO.`
          : t`Continue to finish signing in with SSO.`
      }
    >
      <title>{t`Switch account?`}</title>
      <FormError error={error} />
      <Button size="lg" isLoading={complete.isPending} onClick={() => complete.mutate()}>
        <Trans>Continue with SSO</Trans>
      </Button>
      <Link to="/" className="text-center text-link text-sm underline-offset-4 hover:underline">
        <Trans>Stay in my current account</Trans>
      </Link>
    </AuthCard>
  );
}
