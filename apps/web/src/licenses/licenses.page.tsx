import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import type { Permission } from "@marquekey/platform/roles";
import { Button } from "@marquekey/ui/button.tsx";
import { Checkbox } from "@marquekey/ui/form.tsx";
import { PageHeader } from "@marquekey/ui/page-header.tsx";
import { SearchInput, useDebouncedValue } from "@marquekey/ui/search-input.tsx";
import { Select } from "@marquekey/ui/select.tsx";
import { useInfiniteQuery } from "@tanstack/react-query";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { KeyRound } from "lucide-react";
import { useState } from "react";
import { useCan, useOwnership } from "../infra/can.ts";
import { LoadMore } from "../infra/load-more.tsx";
import { itemsOf } from "../infra/paged.ts";
import type { NavEntry } from "../infra/pages.ts";
import { useProductScope } from "../infra/product-scope.ts";
import { BulkDialog } from "./licenses.bulk.tsx";
import { CreateLicenseDialog } from "./licenses.create.tsx";
import { useStatusLabels } from "./licenses.labels.ts";
import { useNames } from "./licenses.names.tsx";
import { type LicenseFilters, licensesQuery, NO_FILTERS } from "./licenses.queries.ts";
import { EXPIRY_CHOICES, type LicenseListSearch, searchWith, validateLicenseSearch } from "./licenses.search.ts";
import { LicensesTable } from "./licenses.table.tsx";

export const route = "/licenses";

export const permission: Permission = "licenses:manage";

export const validateSearch = validateLicenseSearch;

export const nav: NavEntry = { section: "customers", label: msg`Licenses`, icon: KeyRound };

export function Page() {
  const { t } = useLingui();
  const productId = useProductScope();
  const names = useNames();
  const canManage = useCan("licenses:manage");
  const owns = useOwnership();
  const statusLabels = useStatusLabels();
  const [search, setSearch] = useState("");
  const navigate = useNavigate();
  const urlSearch: LicenseListSearch = validateLicenseSearch(useSearch({ strict: false }));
  const filters: LicenseFilters = {
    ...NO_FILTERS,
    status: urlSearch.status ?? "",
    planId: urlSearch.planId ?? "",
    expiringWithinDays: urlSearch.expiringWithinDays === undefined ? "" : String(urlSearch.expiringWithinDays),
    overLimit: urlSearch.overLimit ?? false,
  };
  const [isCreating, setIsCreating] = useState(false);
  const [isBulk, setIsBulk] = useState(false);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const active = { ...filters, productId, q: useDebouncedValue(search.trim()) };
  const licenses = useInfiniteQuery(licensesQuery(active));
  const items = itemsOf(licenses.data);
  const plans = names.plans.filter((plan) => productId === null || plan.productId === productId);
  const set = <K extends keyof LicenseListSearch>(key: K, value: LicenseListSearch[K] | "" | false) =>
    void navigate({ to: ".", search: searchWith(urlSearch, key, value), replace: true });
  const hasFilters =
    search !== "" ||
    filters.status !== "" ||
    filters.planId !== "" ||
    filters.expiringWithinDays !== "" ||
    filters.overLimit;
  return (
    <>
      <title>{t`Licenses`}</title>
      <PageHeader
        icon={KeyRound}
        title={t`Licenses`}
        description={t`Every license in this mode. Open one to see its terms, instances, usage and document.`}
        actions={
          canManage && (
            <>
              <Button
                variant="outline"
                disabled={productId === null}
                title={productId === null ? t`Pick a product at the top first` : undefined}
                onClick={() => setIsBulk(true)}
              >
                {selected.size > 0 ? t`Change ${selected.size} selected` : t`Change many`}
              </Button>
              <Button onClick={() => setIsCreating(true)}>
                <Trans>Issue license</Trans>
              </Button>
            </>
          )
        }
      />
      <div className="mb-4 flex flex-wrap items-end gap-3">
        <SearchInput
          className="w-full sm:w-72"
          aria-label={t`Search licenses`}
          placeholder={t`Search by key prefix or customer`}
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
        <div className="w-36">
          <Select
            aria-label={t`Status`}
            value={filters.status}
            onChange={(e) => set("status", e.target.value as LicenseListSearch["status"] | "")}
          >
            <option value="">{t`Any status`}</option>
            {(Object.keys(statusLabels) as (keyof typeof statusLabels)[]).map((status) => (
              <option key={status} value={status}>
                {statusLabels[status]}
              </option>
            ))}
          </Select>
        </div>
        <div className="w-44">
          <Select aria-label={t`Plan`} value={filters.planId} onChange={(e) => set("planId", e.target.value)}>
            <option value="">{t`Any plan`}</option>
            {plans.map((plan) => (
              <option key={plan.id} value={plan.id}>
                {plan.name}
              </option>
            ))}
          </Select>
        </div>
        <div className="w-44">
          <Select
            aria-label={t`Ending`}
            value={filters.expiringWithinDays}
            onChange={(e) => set("expiringWithinDays", e.target.value === "" ? "" : Number(e.target.value))}
          >
            <option value="">{t`Any end date`}</option>
            {EXPIRY_CHOICES.map((days) => (
              <option key={days} value={days}>
                {t`Ends within ${days} days`}
              </option>
            ))}
          </Select>
        </div>
        <Checkbox
          label={t`Over a limit`}
          checked={filters.overLimit}
          onChange={(e) => set("overLimit", e.target.checked)}
        />
        {selected.size > 0 && (
          <Button variant="ghost" size="sm" onClick={() => setSelected(new Set())}>
            <Trans>Clear selection</Trans>
          </Button>
        )}
      </div>
      <LicensesTable
        items={items}
        isLoading={licenses.isPending}
        error={licenses.error}
        emptyTitle={hasFilters ? t`No licenses match` : t`No licenses in this mode`}
        emptyDescription={
          hasFilters ? t`Change or clear the filters.` : t`Issue a license to a customer to see it here.`
        }
        selection={
          canManage
            ? {
                ids: selected,
                toggle: (id, checked) =>
                  setSelected((current) => {
                    const next = new Set(current);
                    if (checked) {
                      next.add(id);
                    } else {
                      next.delete(id);
                    }
                    return next;
                  }),
                toggleAll: (checked) =>
                  setSelected(
                    checked
                      ? new Set(items.filter((license) => owns(license.resellerId)).map((license) => license.id))
                      : new Set(),
                  ),
              }
            : undefined
        }
      />
      <LoadMore list={licenses} />
      <CreateLicenseDialog open={isCreating} onClose={() => setIsCreating(false)} productId={productId} />
      {productId !== null && (
        <BulkDialog
          open={isBulk}
          onClose={() => setIsBulk(false)}
          productId={productId}
          filters={active}
          selectedIds={[...selected]}
          onApplied={() => setSelected(new Set())}
        />
      )}
    </>
  );
}
