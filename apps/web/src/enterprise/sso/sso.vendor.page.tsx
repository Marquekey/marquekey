import { Trans, useLingui } from "@lingui/react/macro";
import { FormError, Notice } from "@marquekey/ui/form.tsx";
import { useQuery } from "@tanstack/react-query";
import { useParams, useSearch } from "@tanstack/react-router";
import { AuthCard, safeNext } from "../../auth/auth.forms.tsx";
import { api } from "../../infra/api.ts";
import type { Discovered } from "./sso.queries.ts";
import { ConnectionChoices, OtherMethodLink } from "./sso.sign-in.tsx";

export const route = "/sso/$slug";
export const access = "public";

export function Page() {
  const { t } = useLingui();
  const { slug } = useParams({ strict: false }) as { slug: string };
  const search = useSearch({ strict: false }) as { next?: string };
  const found = useQuery({
    queryKey: ["sso-vendor", slug],
    queryFn: () => api<Discovered>("GET", `/v1/sso/vendors/${encodeURIComponent(slug)}`),
    retry: false,
  });
  return (
    <AuthCard title={t`Sign in with SSO`} description={t`This vendor signs its team in through its identity provider.`}>
      <title>{t`Sign in with SSO`}</title>
      <FormError error={found.error} />
      {found.data?.items.length === 0 && (
        <Notice tone="info">
          <Trans>No SSO is available at this address. Sign in with your email and password.</Trans>
        </Notice>
      )}
      {found.data && <ConnectionChoices found={found.data} next={safeNext(search.next)} />}
      <OtherMethodLink />
    </AuthCard>
  );
}
