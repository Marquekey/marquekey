import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { isEnvironmentMode } from "@marquekey/platform/modes";
import type { Permission } from "@marquekey/platform/roles";
import { EmptyState } from "@marquekey/ui/empty-state.tsx";
import { PageHeader } from "@marquekey/ui/page-header.tsx";
import { LoadingOrError } from "@marquekey/ui/page-state.tsx";
import { useQuery } from "@tanstack/react-query";
import { Fingerprint } from "lucide-react";
import { EnvironmentTrust } from "../enterprise/environments/environments.trust.tsx";
import { LiveWrites } from "../infra/live-writes.tsx";
import { useMode } from "../infra/mode.ts";
import type { NavEntry } from "../infra/pages.ts";
import { useProductScope } from "../infra/product-scope.ts";
import { productQuery, trustQuery } from "../products/products.queries.ts";
import { IssuersSection } from "./trust.issuers.tsx";
import { RootSection } from "./trust.root.tsx";

export const route = "/trust";

export const permission: Permission = "roots:manage";

export const nav: NavEntry = { section: "products", label: msg`Root and issuers`, icon: Fingerprint };

function ProductTrust({ productId }: { productId: string }) {
  const [mode] = useMode();
  const isEnvironment = isEnvironmentMode(mode);
  const product = useQuery({ ...productQuery(productId), enabled: !isEnvironment });
  const trust = useQuery({ ...trustQuery(productId, mode), enabled: !isEnvironment });
  if (isEnvironment) {
    return <EnvironmentTrust productId={productId} mode={mode} />;
  }
  if (!product.data || !trust.data) {
    return <LoadingOrError error={product.error ?? trust.error} />;
  }
  return (
    <div className="flex flex-col gap-6">
      <RootSection productId={productId} slug={product.data.slug} mode={mode} trust={trust.data} />
      <IssuersSection productId={productId} slug={product.data.slug} mode={mode} trust={trust.data} />
    </div>
  );
}

export function Page() {
  const { t } = useLingui();
  const productId = useProductScope();
  return (
    <>
      <title>{t`Root and issuers`}</title>
      <PageHeader
        icon={Fingerprint}
        title={t`Root and issuers`}
        description={t`Who signs the licenses of each product, in the mode you are viewing.`}
      />
      {productId ? (
        <LiveWrites>
          <ProductTrust productId={productId} />
        </LiveWrites>
      ) : (
        <EmptyState
          icon={Fingerprint}
          title={t`Choose a product`}
          description={<Trans>Pick a product in the bar above to see its root and issuers.</Trans>}
        />
      )}
    </>
  );
}
