import { Trans, useLingui } from "@lingui/react/macro";
import { buttonVariants } from "@marquekey/ui/button.tsx";
import { EmptyState } from "@marquekey/ui/empty-state.tsx";
import { useErrorMessage } from "@marquekey/ui/form.tsx";
import { safeHref } from "@marquekey/ui/safe-href.ts";
import { Ban, SearchX, ShieldAlert, TriangleAlert } from "lucide-react";
import { hasCode, hasStatus } from "./api.ts";
import { useBrand, useSiteText } from "./texts.ts";

export function ContactLink({ label }: { label?: string }) {
  const { t } = useLingui();
  const brand = useBrand().data;
  const href = safeHref(brand?.supportUrl ?? (brand?.supportEmail ? `mailto:${brand.supportEmail}` : null));
  if (!href) {
    return null;
  }
  return (
    <a href={href} className={buttonVariants({ variant: "outline" })} rel="noreferrer">
      {label ?? (brand?.supportEmail && !brand.supportUrl ? t`Email ${brand.supportEmail}` : t`Contact us`)}
    </a>
  );
}

export function PortalOff() {
  const { t } = useLingui();
  const closed = useSiteText("portal.closed");
  return (
    <EmptyState
      isPageTitle
      icon={Ban}
      title={t`The portal is closed right now`}
      description={
        closed ?? <Trans>Managing licenses here is not available at the moment. Your licenses keep working.</Trans>
      }
      action={<ContactLink />}
    />
  );
}

export function Unavailable({ error }: { error: unknown }) {
  const { t } = useLingui();
  const errorMessage = useErrorMessage();
  if (hasCode(error, "portal_disabled") || hasCode(error, "store_disabled")) {
    return <PortalOff />;
  }
  if (hasCode(error, "portal_forbidden") || hasStatus(error, 403)) {
    return (
      <EmptyState
        isPageTitle
        icon={ShieldAlert}
        title={t`Only managers can do this`}
        description={<Trans>Ask a manager of your company to do it, or contact us to change your role.</Trans>}
        action={<ContactLink />}
      />
    );
  }
  if (hasStatus(error, 404)) {
    return (
      <EmptyState
        isPageTitle
        icon={SearchX}
        title={t`We could not find this page`}
        description={<Trans>Check the address, or go back to your licenses.</Trans>}
      />
    );
  }
  return (
    <EmptyState
      isPageTitle
      icon={TriangleAlert}
      title={t`Something went wrong`}
      description={error instanceof Error ? errorMessage(error) : undefined}
    />
  );
}
