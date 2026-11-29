import { Trans, useLingui } from "@lingui/react/macro";
import { buttonVariants } from "@marquekey/ui/button.tsx";
import { EmptyState } from "@marquekey/ui/empty-state.tsx";
import { useErrorMessage } from "@marquekey/ui/form.tsx";
import { safeHref } from "@marquekey/ui/safe-href.ts";
import { useQuery } from "@tanstack/react-query";
import { Link, useParams } from "@tanstack/react-router";
import { Ban, SearchX, TriangleAlert } from "lucide-react";
import { hasCode, hasStatus } from "./api.ts";
import { brandQuery, linksQuery } from "./queries.ts";
import { useSiteText } from "./texts.ts";

export function ContactLink({ label, variant }: { label?: string; variant?: "outline" | "default" }) {
  const { t } = useLingui();
  const brand = useQuery(brandQuery).data;
  const href = safeHref(brand?.supportUrl ?? (brand?.supportEmail ? `mailto:${brand.supportEmail}` : null));
  if (!href) {
    return null;
  }
  return (
    <a href={href} className={buttonVariants({ variant: variant ?? "outline" })} rel="noreferrer">
      {label ?? (brand?.supportEmail && !brand.supportUrl ? t`Email ${brand.supportEmail}` : t`Contact us`)}
    </a>
  );
}

export function ContactSalesLink({
  catalog,
  plan,
  variant,
}: {
  catalog: { contactSalesEnabled: boolean; product: { slug: string } };
  plan?: string;
  variant?: "outline" | "default";
}) {
  const { t } = useLingui();
  if (!catalog.contactSalesEnabled) {
    return <ContactLink label={t`Contact sales`} variant={variant ?? "outline"} />;
  }
  return (
    <Link
      to="/$slug/contact"
      params={{ slug: catalog.product.slug }}
      search={plan === undefined ? {} : { plan }}
      className={buttonVariants({ variant: variant ?? "outline" })}
    >
      <Trans>Contact sales</Trans>
    </Link>
  );
}

function ClosedActions() {
  const { t } = useLingui();
  const { slug } = useParams({ strict: false }) as { slug?: string };
  const links = useQuery({ ...linksQuery(slug ?? ""), enabled: slug !== undefined }).data;
  const salesContactHref = safeHref(links?.salesContactUrl);
  return (
    <div className="flex flex-wrap justify-center gap-2">
      {salesContactHref && (
        <a href={salesContactHref} className={buttonVariants({ variant: "default" })} rel="noreferrer">
          {t`Contact sales`}
        </a>
      )}
      <ContactLink />
    </div>
  );
}

export function Unavailable({ error, isPageTitle = true }: { error: unknown; isPageTitle?: boolean }) {
  const { t } = useLingui();
  const closed = useSiteText("store.closed");
  const errorMessage = useErrorMessage();
  if (hasCode(error, "store_disabled")) {
    return (
      <EmptyState
        isPageTitle={isPageTitle}
        icon={Ban}
        title={t`The store is closed right now`}
        description={
          closed ?? <Trans>Purchases are not available at the moment. Existing licenses keep working.</Trans>
        }
        action={<ClosedActions />}
      />
    );
  }
  if (hasStatus(error, 404)) {
    return (
      <EmptyState
        isPageTitle={isPageTitle}
        icon={SearchX}
        title={t`We could not find this page`}
        description={<Trans>Check the address, or go back to the store.</Trans>}
      />
    );
  }
  return (
    <EmptyState
      isPageTitle={isPageTitle}
      icon={TriangleAlert}
      title={t`Something went wrong`}
      description={error instanceof Error ? errorMessage(error) : undefined}
    />
  );
}
