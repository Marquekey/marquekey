import { Trans, useLingui } from "@lingui/react/macro";
import { buttonVariants } from "@marquekey/ui/button.tsx";
import { CopyTextButton } from "@marquekey/ui/copy-button.tsx";
import { EmptyState } from "@marquekey/ui/empty-state.tsx";
import { formatDateTime } from "@marquekey/ui/format.ts";
import { LoadingOrError } from "@marquekey/ui/page-state.tsx";
import { useQuery } from "@tanstack/react-query";
import { useParams } from "@tanstack/react-router";
import { ExternalLink, Link2Off, MonitorSmartphone } from "lucide-react";
import { hasCode } from "../infra/api.ts";
import { ContactLink, Unavailable } from "../infra/unavailable.tsx";
import { type ActivationLinkPage, activationLinkQuery, deepLinkHref } from "./activate.queries.ts";

export const route = "/a/$code";

function CodeDisplay({ code }: { code: string }) {
  return (
    <div className="flex flex-col items-center gap-3">
      <p
        className="select-all break-all font-mono font-semibold text-4xl tracking-[0.18em] tabular-nums sm:text-5xl"
        translate="no"
      >
        {code}
      </p>
      <CopyTextButton value={code} size="sm">
        <Trans>Copy code</Trans>
      </CopyTextButton>
    </div>
  );
}

function Activation({ link }: { link: ActivationLinkPage }) {
  const { t } = useLingui();
  const href = deepLinkHref(link.deepLink);
  const product = link.product.name;
  const expiresAt = formatDateTime(link.expiresAt);
  return (
    <section
      aria-labelledby="activate-title"
      className="mx-auto flex w-full max-w-xl flex-col gap-8 rounded-xl border bg-card px-5 py-8 text-center sm:px-10"
    >
      <title>{t`Activate ${product}`}</title>
      <header className="flex flex-col items-center gap-2">
        <MonitorSmartphone aria-hidden="true" className="size-6 text-ring" />
        <h1 id="activate-title" className="text-balance font-semibold text-2xl">
          <Trans>Activate {product}</Trans>
        </h1>
        <p className="text-muted-foreground text-sm">
          <Trans>License: {link.planName}</Trans>
        </p>
      </header>
      {href && (
        <div className="flex flex-col items-center gap-2">
          <a href={href} className={buttonVariants({ size: "lg" })}>
            <ExternalLink aria-hidden="true" />
            <Trans>Open in {product}</Trans>
          </a>
          <p className="text-muted-foreground text-sm">
            <Trans>On the machine where {product} is installed.</Trans>
          </p>
        </div>
      )}
      <div className="flex flex-col gap-4 border-t pt-6">
        <p className="text-pretty text-sm">
          {href ? (
            <Trans>Or type this code on the license screen of {product}:</Trans>
          ) : (
            <Trans>Type this code on the license screen of {product}:</Trans>
          )}
        </p>
        <CodeDisplay code={link.code} />
      </div>
      <p className="text-muted-foreground text-xs">
        <Trans>The code works once and until {expiresAt}. Your license key is never shown here.</Trans>
      </p>
    </section>
  );
}

function Invalid() {
  const { t } = useLingui();
  return (
    <EmptyState
      isPageTitle
      icon={Link2Off}
      title={t`This activation link does not work`}
      description={
        <Trans>
          It may have expired or already been used. Ask whoever sent it for a new one, or create one from your licenses.
        </Trans>
      }
      action={<ContactLink />}
    />
  );
}

export function Page() {
  const { code } = useParams({ strict: false }) as { code: string };
  const query = useQuery(activationLinkQuery(code));
  if (query.isPending) {
    return <LoadingOrError error={null} />;
  }
  if (query.isError) {
    return hasCode(query.error, "activation_code_invalid") ? <Invalid /> : <Unavailable error={query.error} />;
  }
  return <Activation link={query.data} />;
}
