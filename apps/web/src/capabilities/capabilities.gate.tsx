import { useLingui } from "@lingui/react/macro";
import { EnterpriseLock, type EnterpriseLockLinks } from "@marquekey/ui/enterprise-lock.tsx";
import { FormError, Notice } from "@marquekey/ui/form.tsx";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { useMe } from "../infra/session.ts";
import { salesUrlOf } from "../license/license.sales.ts";
import { lockAudience } from "./capabilities.gate-state.ts";
import { type Capability, capabilitiesQuery } from "./capabilities.queries.ts";

const LICENSE_PATH = "/organization/license";

export function useCapabilityGate(capability: Capability) {
  const capabilities = useQuery(capabilitiesQuery);
  const state = capabilities.data?.items.find((item) => item.capability === capability);
  return {
    isPending: capabilities.isPending,
    error: capabilities.error,
    state,
    isLocked: state?.status === "locked",
    isEnabled: state?.status === "enabled",
    licenseState: capabilities.data?.state,
    upgradeUrl: capabilities.data?.upgradeUrl ?? null,
  };
}

export function EnterpriseLockCard({ capability, feature }: { capability: Capability; feature: string }) {
  const navigate = useNavigate();
  const me = useMe();
  const gate = useCapabilityGate(capability);
  if (!gate.isLocked || !gate.licenseState) {
    return null;
  }
  const links: EnterpriseLockLinks = {
    contactSales: salesUrlOf(gate.upgradeUrl),
    trial: null,
  };
  return (
    <EnterpriseLock
      feature={feature}
      audience={lockAudience({ isOperator: me.user.isInstanceOperator, licenseState: gate.licenseState })}
      links={links}
      onOpenLicense={() => navigate({ to: LICENSE_PATH })}
    />
  );
}

export function EnterpriseGate({
  capability,
  feature,
  lockedNotice,
  keepWhenLocked = false,
  children,
}: {
  capability: Capability;
  feature: string;
  lockedNotice?: ReactNode;
  keepWhenLocked?: boolean;
  children: ReactNode | ((isLocked: boolean) => ReactNode);
}) {
  const { t } = useLingui();
  const gate = useCapabilityGate(capability);
  const render = (isLocked: boolean) => (typeof children === "function" ? children(isLocked) : children);
  if (gate.isPending) {
    return <p className="text-muted-foreground text-sm">{t`Loading…`}</p>;
  }
  if (gate.error || !gate.state || !gate.licenseState) {
    return <FormError error={gate.error} />;
  }
  if (!gate.isLocked) {
    return <>{render(false)}</>;
  }
  if (lockedNotice) {
    return (
      <>
        <Notice tone="warning">{lockedNotice}</Notice>
        {render(true)}
      </>
    );
  }
  return (
    <>
      <EnterpriseLockCard capability={capability} feature={feature} />
      {keepWhenLocked && render(true)}
    </>
  );
}
