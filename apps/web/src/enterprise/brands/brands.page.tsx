import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { LOCALES } from "@marquekey/i18n";
import type { Permission } from "@marquekey/platform/roles";
import { fieldMessageOf } from "@marquekey/ui/api-error.ts";
import { Badge } from "@marquekey/ui/badge.tsx";
import { Button } from "@marquekey/ui/button.tsx";
import { Dialog } from "@marquekey/ui/dialog.tsx";
import { Field, FormError, Input } from "@marquekey/ui/form.tsx";
import { PageHeader } from "@marquekey/ui/page-header.tsx";
import { Select } from "@marquekey/ui/select.tsx";
import { Table, TableHead, TableState, Td, Th } from "@marquekey/ui/table.tsx";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Palette } from "lucide-react";
import { useId, useState } from "react";
import { DEFAULT_COLORS } from "../../brand/brand.queries.ts";
import { EnterpriseGate } from "../../capabilities/capabilities.gate.tsx";
import { api } from "../../infra/api.ts";
import { LoadMore } from "../../infra/load-more.tsx";
import { itemsOf } from "../../infra/paged.ts";
import type { NavEntry } from "../../infra/pages.ts";
import { productListQuery } from "../../products/products.queries.ts";
import {
  assignmentsQuery,
  BRANDS_KEY,
  type BrandAssignment,
  type BrandSummary,
  brandsQuery,
} from "./brands.queries.ts";

export const route = "/organization/brands";

export const permission: Permission = "brands:manage";

export const nav: NavEntry = {
  section: "enterprise",
  label: msg`Brands`,
  icon: Palette,
  capability: "brands.multiple",
};

const SAME = "";

function NewBrandDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const nameId = useId();
  const [name, setName] = useState("");
  const create = useMutation({
    mutationFn: () => api("POST", "/v1/brands", { name: name.trim(), colors: DEFAULT_COLORS }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: BRANDS_KEY });
      setName("");
      onClose();
    },
  });
  return (
    <Dialog open={open} onClose={onClose} title={t`New brand`}>
      <form
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          create.mutate();
        }}
      >
        <Field
          label={t`Name`}
          htmlFor={nameId}
          error={fieldMessageOf(create.error, "name")}
          hint={t`The colors start neutral; you can change them afterwards.`}
        >
          <Input id={nameId} required maxLength={80} value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <FormError error={create.error} />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" onClick={onClose}>
            <Trans>Cancel</Trans>
          </Button>
          <Button type="submit" isLoading={create.isPending}>
            <Trans>Create brand</Trans>
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function BrandChoice({
  id,
  value,
  brands,
  sameLabel,
  onChange,
}: {
  id: string;
  value: string;
  brands: BrandSummary[];
  sameLabel: string;
  onChange: (value: string) => void;
}) {
  return (
    <Select id={id} value={value} onChange={(e) => onChange(e.target.value)}>
      <option value={SAME}>{sameLabel}</option>
      {brands.map((brand) => (
        <option key={brand.id} value={brand.id}>
          {brand.name}
        </option>
      ))}
    </Select>
  );
}

function ProductAssignments({ product, brands }: { product: { id: string; name: string }; brands: BrandSummary[] }) {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const ids = useId();
  const stored = useQuery(assignmentsQuery(product.id));
  const [draft, setDraft] = useState<Record<string, string> | null>(null);
  const values =
    draft ??
    Object.fromEntries((stored.data ?? []).map((assignment) => [assignment.locale ?? "default", assignment.brandId]));
  const save = useMutation({
    mutationFn: () => {
      const assignments: BrandAssignment[] = Object.entries(values)
        .filter(([, brandId]) => brandId !== SAME)
        .map(([locale, brandId]) => ({ locale: locale === "default" ? null : locale, brandId }));
      return api("PUT", `/v1/products/${product.id}/brand-assignments`, { assignments });
    },
    onSuccess: async () => {
      setDraft(null);
      await queryClient.invalidateQueries({ queryKey: [...BRANDS_KEY, "assignments", product.id] });
    },
  });
  const set = (key: string, brandId: string) => setDraft({ ...values, [key]: brandId });
  const defaultBrand = brands.find((brand) => brand.default);
  return (
    <section className="flex flex-col gap-3 rounded-lg border p-4" aria-labelledby={`${ids}-title`}>
      <h3 className="font-medium text-sm" id={`${ids}-title`}>
        {product.name}
      </h3>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={t`Brand of the product`} htmlFor={`${ids}-default`}>
          <BrandChoice
            id={`${ids}-default`}
            value={values.default ?? SAME}
            brands={brands}
            sameLabel={defaultBrand ? t`Default brand (${defaultBrand.name})` : t`Default brand`}
            onChange={(brandId) => set("default", brandId)}
          />
        </Field>
        {LOCALES.map(({ code, name }) => (
          <Field key={code} label={t`Brand in ${name}`} htmlFor={`${ids}-${code}`}>
            <BrandChoice
              id={`${ids}-${code}`}
              value={values[code] ?? SAME}
              brands={brands}
              sameLabel={t`Same as the product`}
              onChange={(brandId) => set(code, brandId)}
            />
          </Field>
        ))}
      </div>
      <FormError error={stored.error ?? save.error} />
      <div className="flex justify-end">
        <Button onClick={() => save.mutate()} isLoading={save.isPending} disabled={draft === null}>
          <Trans>Save assignments</Trans>
        </Button>
      </div>
    </section>
  );
}

function BrandsPanel() {
  const { t } = useLingui();
  const list = useInfiniteQuery(brandsQuery(true));
  const productList = useInfiniteQuery(productListQuery(false));
  const brands = itemsOf(list.data);
  const productItems = itemsOf(productList.data);
  const [isCreating, setIsCreating] = useState(false);
  return (
    <>
      <PageHeader
        icon={Palette}
        title={t`Brands`}
        description={t`Give each product its own name, logo and colors in the store, the portal and the emails, optionally by language.`}
        actions={
          <Button onClick={() => setIsCreating(true)}>
            <Trans>New brand</Trans>
          </Button>
        }
      />
      <Table label={t`Brands`}>
        <TableHead>
          <tr>
            <Th>
              <Trans>Name</Trans>
            </Th>
            <Th>
              <Trans>Status</Trans>
            </Th>
          </tr>
        </TableHead>
        <tbody>
          <TableState
            columns={2}
            isLoading={list.isPending}
            error={list.error}
            isEmpty={brands.length === 0}
            emptyIcon={Palette}
            emptyTitle={t`No brands`}
            emptyDescription={t`Create your first brand from the Brand page.`}
          />
          {brands.map((brand) => (
            <tr key={brand.id}>
              <Td>{brand.name}</Td>
              <Td>{brand.default ? <Badge tone="neutral">{t`Default`}</Badge> : null}</Td>
            </tr>
          ))}
        </tbody>
      </Table>
      <LoadMore list={list} />
      <div className="mt-6 flex flex-col gap-3">
        <h2 className="font-medium">
          <Trans>Brand of each product</Trans>
        </h2>
        <p className="text-muted-foreground text-sm">
          <Trans>
            A verified domain of a brand always shows that brand. Otherwise the language, then the product, then the
            default brand decide.
          </Trans>
        </p>
        {brands.length > 0 &&
          productItems.map((product) => <ProductAssignments key={product.id} product={product} brands={brands} />)}
        <FormError error={productList.error} />
        <LoadMore list={productList} />
      </div>
      <NewBrandDialog open={isCreating} onClose={() => setIsCreating(false)} />
    </>
  );
}

export function Page() {
  const { t } = useLingui();
  return (
    <>
      <title>{t`Brands`}</title>
      <EnterpriseGate capability="brands.multiple" feature={t`Several brands`}>
        <BrandsPanel />
      </EnterpriseGate>
    </>
  );
}
