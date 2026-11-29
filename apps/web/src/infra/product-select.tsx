import { Trans, useLingui } from "@lingui/react/macro";
import { Select } from "@marquekey/ui/select.tsx";
import { useQuery } from "@tanstack/react-query";
import { productsQuery } from "./product.queries.ts";
import { useSelectedProduct } from "./product.ts";

export function ProductSelect({ vendorId }: { vendorId: string }) {
  const { t } = useLingui();
  const products = useQuery(productsQuery(vendorId));
  const [selected, setSelected] = useSelectedProduct(vendorId);
  if (products.isError) {
    return (
      <p role="alert" className="text-destructive text-sm">
        <Trans>Could not load your products.</Trans>
      </p>
    );
  }
  if (!products.data || products.data.length === 0) {
    return null;
  }
  const current = products.data.find((product) => product.id === selected)?.name ?? t`All products`;
  return (
    <div className="min-w-0 flex-1 sm:max-w-64 sm:flex-none" title={current}>
      <Select
        aria-label={t`Product`}
        value={selected ?? ""}
        onChange={(event) => setSelected(event.target.value || null)}
      >
        <option value="">{t`All products`}</option>
        {products.data.map((product) => (
          <option key={product.id} value={product.id}>
            {product.name}
          </option>
        ))}
      </Select>
    </div>
  );
}
