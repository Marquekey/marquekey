import { Trans, useLingui } from "@lingui/react/macro";
import { Badge } from "@marquekey/ui/badge.tsx";
import { EmptyState } from "@marquekey/ui/empty-state.tsx";
import { Notice } from "@marquekey/ui/form.tsx";
import type { Mode } from "@marquekey/ui/mode-switch.tsx";
import { LoadingOrError } from "@marquekey/ui/page-state.tsx";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Layers } from "lucide-react";
import { useCapabilityGate } from "../../capabilities/capabilities.gate.tsx";
import { useVendorId } from "../../infra/product-scope.ts";
import { productQuery, trustQuery } from "../../products/products.queries.ts";
import { IssuersSection } from "../../trust/trust.issuers.tsx";
import { RootSection } from "../../trust/trust.root.tsx";
import { environmentsQuery } from "./environments.queries.ts";

export function EnvironmentTrust({ productId, mode }: { productId: string; mode: Mode }) {
  const { t } = useLingui();
  const environments = useQuery(environmentsQuery(useVendorId()));
  const product = useQuery(productQuery(productId));
  const trust = useQuery(trustQuery(productId, mode));
  const gate = useCapabilityGate("products.environments");
  const environment = environments.data?.find((row) => row.mode === mode && row.productId === productId);
  if (environments.data && !environment) {
    return (
      <EmptyState
        icon={Layers}
        title={t`This environment does not exist`}
        description={<Trans>It may belong to another product. Choose one from the list of environments.</Trans>}
        action={
          <Link to="/developers/environments" className="font-medium text-sm underline underline-offset-2">
            <Trans>Manage environments</Trans>
          </Link>
        }
      />
    );
  }
  if (!environment || !product.data || !trust.data) {
    return <LoadingOrError error={environments.error ?? product.error ?? trust.error} />;
  }
  const isArchived = environment.archivedAt !== null;
  const isReadOnly = isArchived || gate.isLocked;
  return (
    <div className="flex flex-col gap-6">
      <section className="flex flex-col gap-3 rounded-xl border bg-card p-5" aria-label={environment.name}>
        <div className="flex flex-wrap items-center gap-2">
          <span aria-hidden="true" className="size-3 rounded-full" style={{ backgroundColor: environment.color }} />
          <h2 className="font-semibold text-base">{environment.name}</h2>
          {isArchived && (
            <Badge tone="neutral">
              <Trans>Archived</Trans>
            </Badge>
          )}
        </div>
        {isArchived && (
          <Notice tone="warning">
            <Trans>
              This environment is archived, so its root and issuers cannot change. Its documents expire on their own.
            </Trans>
          </Notice>
        )}
        {!isArchived && gate.isLocked && (
          <Notice tone="warning">
            <Trans>
              Your license does not include environments, so this one is read only. Its instances keep refreshing.
            </Trans>
          </Notice>
        )}
        <Link to="/developers/environments" className="font-medium text-sm underline underline-offset-2">
          <Trans>Manage environments</Trans>
        </Link>
      </section>
      <RootSection
        productId={productId}
        slug={product.data.slug}
        mode={mode}
        trust={trust.data}
        isReadOnly={isReadOnly}
      />
      <IssuersSection
        productId={productId}
        slug={product.data.slug}
        mode={mode}
        trust={trust.data}
        isReadOnly={isReadOnly}
      />
    </div>
  );
}
