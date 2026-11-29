import { useLingui } from "@lingui/react/macro";
import { ApiError } from "@marquekey/ui/api-error.ts";
import { PageHeader } from "@marquekey/ui/page-header.tsx";
import { LoadingOrError } from "@marquekey/ui/page-state.tsx";
import { useQuery } from "@tanstack/react-query";
import { Link, Navigate } from "@tanstack/react-router";
import { ChevronRight, Store } from "lucide-react";
import { productsQuery } from "../infra/queries.ts";
import { Unavailable } from "../infra/unavailable.tsx";

export const route = "/";

export function Page() {
  const { t } = useLingui();
  const products = useQuery(productsQuery);
  if (products.isError) {
    return <Unavailable error={products.error} />;
  }
  if (!products.data) {
    return <LoadingOrError error={null} />;
  }
  const [only, ...others] = products.data.data;
  if (only && others.length === 0) {
    return <Navigate to="/$slug" params={{ slug: only.slug }} replace />;
  }
  return (
    <>
      <title>{t`Store`}</title>
      <PageHeader icon={Store} title={t`Choose a product`} description={t`Pick what you want to buy.`} />
      {only ? (
        <ul className="grid gap-3 sm:grid-cols-2">
          {products.data.data.map((product) => (
            <li key={product.slug}>
              <Link
                to="/$slug"
                params={{ slug: product.slug }}
                className="flex items-center justify-between rounded-xl border bg-card px-5 py-4 font-medium hover:border-input"
              >
                {product.name}
                <ChevronRight aria-hidden="true" className="size-4 text-muted-foreground" />
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <Unavailable isPageTitle={false} error={new ApiError(404, { code: "store_disabled" })} />
      )}
    </>
  );
}
