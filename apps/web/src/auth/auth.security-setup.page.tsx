import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { Navigate, useNavigate, useSearch } from "@tanstack/react-router";
import { homeOf } from "../infra/nav.ts";
import { currentVendorOf, meQuery } from "../infra/session.ts";
import { safeNext } from "./auth.forms.tsx";
import { SecondFactorSetup } from "./auth.second-factor-setup.tsx";

export const route = "/security-setup";

export function Page() {
  const { t } = useLingui();
  const search = useSearch({ strict: false }) as { next?: string };
  const navigate = useNavigate();
  const me = useQuery(meQuery);
  const isReseller = me.data ? currentVendorOf(me.data)?.resellerId != null : false;
  const asked = safeNext(search.next);
  const next = asked === "/" ? homeOf(isReseller) : asked;
  if (me.data?.session.secondFactorAt) {
    return <Navigate to={next} />;
  }
  return (
    <>
      <title>{t`Set up two-factor authentication`}</title>
      <SecondFactorSetup onSkip={() => void navigate({ to: next })} />
    </>
  );
}
