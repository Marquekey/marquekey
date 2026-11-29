import { Trans, useLingui } from "@lingui/react/macro";
import { ApiError, authRequest } from "@marquekey/ui/api-error.ts";
import { Button } from "@marquekey/ui/button.tsx";
import { FormError } from "@marquekey/ui/form.tsx";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { AuthCard } from "../../auth/auth.forms.tsx";
import { goTo } from "../../infra/go-to.ts";
import { meQuery } from "../../infra/session.ts";
import { ssoErrorMessage } from "./sso.queries.ts";

export const route = "/sso/link";
export const access = "public";

export function Page() {
  const { t, i18n } = useLingui();
  const search = useSearch({ strict: false }) as { request?: string };
  const requestId = search.request ?? "";
  const here = `/sso/link?request=${encodeURIComponent(requestId)}`;
  const navigate = useNavigate();
  const me = useQuery(meQuery);
  const link = useMutation({
    mutationFn: () => authRequest<{ redirectTo: string }>("POST", "/sso/confirm-link", { requestId }),
    onSuccess: (result) => goTo(result.redirectTo),
  });
  const signOut = useMutation({
    mutationFn: () => authRequest("POST", "/sign-out", {}),
    onSuccess: () => navigate({ to: "/login", search: { next: here } }),
  });
  const needsFreshSignIn = link.error instanceof ApiError && link.error.code === "reauth_required";
  const linkError = link.error instanceof ApiError ? i18n._(ssoErrorMessage(link.error.code)) : link.error;
  const isSignedIn = Boolean(me.data) && me.data?.session.authMethod !== "sso";
  return (
    <AuthCard
      title={t`Link your account`}
      description={t`An account with this email already exists. Sign in with your own method once to confirm it is yours; after that SSO signs you in.`}
    >
      <title>{t`Link your account`}</title>
      {!isSignedIn && (
        <Button size="lg" onClick={() => navigate({ to: "/login", search: { next: here } })}>
          <Trans>Sign in with your own method</Trans>
        </Button>
      )}
      {isSignedIn && me.data && (
        <div className="flex flex-col gap-4">
          <p className="text-sm">
            <Trans>
              Signed in as <span className="font-medium">{me.data.user.email}</span>.
            </Trans>
          </p>
          {needsFreshSignIn ? (
            <>
              <p className="text-muted-foreground text-sm">
                <Trans>Your sign-in is older than this link. Sign in again to confirm it.</Trans>
              </p>
              <Button size="lg" isLoading={signOut.isPending} onClick={() => signOut.mutate()}>
                <Trans>Sign in again</Trans>
              </Button>
            </>
          ) : (
            <Button size="lg" isLoading={link.isPending} onClick={() => link.mutate()}>
              <Trans>Link and continue</Trans>
            </Button>
          )}
          <FormError error={needsFreshSignIn ? null : linkError} />
        </div>
      )}
      <Link to="/" className="text-center text-link text-sm underline-offset-4 hover:underline">
        <Trans>Cancel</Trans>
      </Link>
    </AuthCard>
  );
}
