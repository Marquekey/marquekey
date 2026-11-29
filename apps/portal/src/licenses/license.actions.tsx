import { Trans, useLingui } from "@lingui/react/macro";
import { Button, buttonVariants } from "@marquekey/ui/button.tsx";
import { FormError } from "@marquekey/ui/form.tsx";
import { safeHref } from "@marquekey/ui/safe-href.ts";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { WifiOff } from "lucide-react";
import { api } from "../infra/api.ts";
import { leaveTo } from "../infra/mode.ts";
import { linksQuery } from "../infra/queries.ts";
import type { PortalLicense } from "../infra/types.ts";

function ExternalAction({
  href,
  label,
  variant,
}: {
  href: string | null;
  label: string;
  variant?: "outline" | "default";
}) {
  if (href === null) {
    return null;
  }
  return (
    <a href={href} className={buttonVariants({ variant: variant ?? "outline" })} rel="noreferrer">
      {label}
    </a>
  );
}

function UpgradeAction({ license }: { license: PortalLicense }) {
  const { t } = useLingui();
  const links = useQuery(linksQuery(license.product.slug)).data;
  if (license.canChange) {
    return (
      <Link
        to="/$slug/licenses/$licenseId/change"
        params={{ slug: license.product.slug, licenseId: license.id }}
        className={buttonVariants({ variant: "default" })}
      >
        <Trans>Change plan</Trans>
      </Link>
    );
  }
  if (!license.isManager) {
    return null;
  }
  if (license.channel === "sales" && links?.salesContactUrl) {
    return <ExternalAction href={safeHref(links.salesContactUrl)} label={t`Contact sales`} />;
  }
  if (license.canUpgrade && links?.storeUrl) {
    return (
      <ExternalAction
        href={safeHref(`${links.storeUrl}/buy?license=${encodeURIComponent(license.id)}`)}
        label={t`Upgrade`}
        variant="default"
      />
    );
  }
  return null;
}

function OfflineAction({ license }: { license: PortalLicense }) {
  if (!(license.canActivateOffline || license.canDeactivateOffline)) {
    return null;
  }
  return (
    <Link
      to="/$slug/offline"
      params={{ slug: license.product.slug }}
      search={{ license: license.id }}
      className={buttonVariants({ variant: "outline" })}
    >
      <WifiOff aria-hidden="true" />
      {license.canActivateOffline ? <Trans>Activate without network</Trans> : <Trans>Deactivate without network</Trans>}
    </Link>
  );
}

export function LicenseActions({ license }: { license: PortalLicense }) {
  const billing = useMutation({
    mutationFn: () => api<{ url: string }>("POST", `/v1/portal/licenses/${license.id}/billing-portal`),
    onSuccess: (session) => leaveTo(session.url),
  });
  const renew = useMutation({
    mutationFn: () => api<{ url: string }>("POST", `/v1/portal/licenses/${license.id}/renew`),
    onSuccess: (checkout) => leaveTo(checkout.url),
  });
  const showRenew = license.canRenew;
  const showBilling = license.canManageBilling;
  const hasUpgrade = license.canChange || license.isManager;
  if (!(showRenew || showBilling || hasUpgrade)) {
    return null;
  }
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap gap-2">
        {showRenew && (
          <Button isLoading={renew.isPending} onClick={() => renew.mutate()}>
            <Trans>Renew</Trans>
          </Button>
        )}
        <UpgradeAction license={license} />
        <OfflineAction license={license} />
        {showBilling && (
          <Button variant="outline" isLoading={billing.isPending} onClick={() => billing.mutate()}>
            <Trans>Manage billing</Trans>
          </Button>
        )}
      </div>
      <FormError error={renew.error ?? billing.error} />
    </div>
  );
}
