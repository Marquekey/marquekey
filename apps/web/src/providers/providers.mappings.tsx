import { Trans, useLingui } from "@lingui/react/macro";
import { fieldMessageOf } from "@marquekey/ui/api-error.ts";
import { Badge } from "@marquekey/ui/badge.tsx";
import { Button } from "@marquekey/ui/button.tsx";
import { ConfirmDialog } from "@marquekey/ui/confirm-dialog.tsx";
import { Dialog } from "@marquekey/ui/dialog.tsx";
import { Checkbox, Field, FormError, Input } from "@marquekey/ui/form.tsx";
import { type RowAction, RowActions } from "@marquekey/ui/row-actions.tsx";
import { Select } from "@marquekey/ui/select.tsx";
import { Table, TableHead, TableRow, TableState, Td, Th } from "@marquekey/ui/table.tsx";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Pencil, Trash2, Waypoints } from "lucide-react";
import { useId, useState } from "react";
import { api } from "../infra/api.ts";
import { useCanOn } from "../infra/can.ts";
import { LoadMore } from "../infra/load-more.tsx";
import { useMode } from "../infra/mode.ts";
import { itemsOf, useAllItems } from "../infra/paged.ts";
import { productsQuery } from "../infra/product.queries.ts";
import { useVendorId } from "../infra/product-scope.ts";
import { plansQuery } from "../plans/plans.queries.ts";
import { useProviderLabels } from "./providers.labels.ts";
import {
  catalogQuery,
  type Interval,
  mappingsQuery,
  type PaymentProvider,
  PROVIDERS_KEY,
  type ProviderMapping,
} from "./providers.queries.ts";

const INTERVALS: Interval[] = ["P1M", "P3M", "P6M", "P1Y"];

interface Draft {
  productId: string;
  externalRef: string;
  planId: string;
  instances: string;
  term: Interval | "perpetual" | "";
  supportLevelKey: string;
  checkoutUrl: string;
  enabled: boolean;
}

function draftOf(mapping: ProviderMapping | null): Draft {
  return {
    productId: mapping?.productId ?? "",
    externalRef: mapping?.externalRef ?? "",
    planId: mapping?.planId ?? "",
    instances: String(mapping?.instances ?? 1),
    term: mapping?.perpetual ? "perpetual" : (mapping?.interval ?? ""),
    supportLevelKey: mapping?.supportLevelKey ?? "",
    checkoutUrl: mapping?.checkoutUrl ?? "",
    enabled: mapping?.enabled ?? true,
  };
}

function MappingDialog({
  provider,
  mapping,
  open,
  onClose,
}: {
  provider: PaymentProvider;
  mapping: ProviderMapping | null;
  open: boolean;
  onClose: () => void;
}) {
  const { t } = useLingui();
  const [mode] = useMode();
  const vendorId = useVendorId();
  const queryClient = useQueryClient();
  const labels = useProviderLabels();
  const ids = {
    product: useId(),
    ref: useId(),
    plan: useId(),
    instances: useId(),
    term: useId(),
    support: useId(),
    url: useId(),
  };
  const [draft, setDraft] = useState(() => draftOf(mapping));
  const set = (patch: Partial<Draft>) => setDraft((current) => ({ ...current, ...patch }));
  const products = useQuery(productsQuery(vendorId));
  const plans = useAllItems({ ...plansQuery(draft.productId || null, false), enabled: draft.productId !== "" });
  const catalog = useQuery(catalogQuery(mode, provider.id));
  const save = useMutation({
    mutationFn: () => {
      const body = {
        planId: draft.planId,
        instances: Number(draft.instances),
        interval: draft.term === "" || draft.term === "perpetual" ? null : draft.term,
        perpetual: draft.term === "perpetual",
        supportLevelKey: draft.supportLevelKey.trim() === "" ? null : draft.supportLevelKey.trim(),
        checkoutUrl: draft.checkoutUrl.trim() === "" ? null : draft.checkoutUrl.trim(),
        enabled: draft.enabled,
      };
      return mapping
        ? api("PATCH", `/v1/providers/${provider.id}/mappings/${mapping.id}`, body)
        : api("POST", `/v1/providers/${provider.id}/mappings`, {
            ...body,
            productId: draft.productId,
            externalRef: draft.externalRef.trim(),
          });
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: PROVIDERS_KEY });
      onClose();
    },
  });
  const planItems = plans.items;
  const suggestions = catalog.data?.entries ?? [];
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={mapping ? t`Edit mapping` : t`Map a product of ${provider.accountLabel}`}
      description={t`Each product, variant or price of the provider that sells licenses maps to a plan of your product.`}
    >
      <form
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          save.mutate();
        }}
      >
        <Field label={t`Product`} htmlFor={ids.product} error={fieldMessageOf(save.error, "productId")}>
          <Select
            id={ids.product}
            required
            disabled={mapping !== null}
            value={draft.productId}
            onChange={(event) => set({ productId: event.target.value, planId: "" })}
          >
            <option value="">{t`Choose a product`}</option>
            {(products.data ?? []).map((product) => (
              <option key={product.id} value={product.id}>
                {product.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field
          label={t`Provider product, variant or price`}
          htmlFor={ids.ref}
          error={fieldMessageOf(save.error, "externalRef")}
          hint={t`The id that the provider sends with each purchase.`}
        >
          <Input
            id={ids.ref}
            required
            readOnly={mapping !== null}
            list={`${ids.ref}-list`}
            autoComplete="off"
            spellCheck={false}
            maxLength={200}
            value={draft.externalRef}
            onChange={(event) => set({ externalRef: event.target.value })}
          />
          <datalist id={`${ids.ref}-list`}>
            {suggestions.map((item) => (
              <option key={item.ref} value={item.ref}>
                {item.name}
              </option>
            ))}
          </datalist>
        </Field>
        {mapping === null && (
          <div className="flex flex-col items-start gap-1">
            <Button
              type="button"
              variant="outline"
              size="sm"
              isLoading={catalog.isFetching}
              onClick={() => catalog.refetch()}
            >
              <Trans>Load the catalog of the provider</Trans>
            </Button>
            <FormError error={catalog.error} />
          </div>
        )}
        <Field label={t`Plan`} htmlFor={ids.plan} error={fieldMessageOf(save.error, "planId")}>
          <Select
            id={ids.plan}
            required
            disabled={draft.productId === ""}
            value={draft.planId}
            onChange={(event) => set({ planId: event.target.value })}
          >
            <option value="">{t`Choose a plan`}</option>
            {planItems.map((plan) => (
              <option key={plan.id} value={plan.id}>
                {plan.name}
              </option>
            ))}
          </Select>
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field
            label={t`Instances per unit`}
            htmlFor={ids.instances}
            error={fieldMessageOf(save.error, "instances")}
            hint={t`The quantity bought multiplies this.`}
          >
            <Input
              id={ids.instances}
              type="number"
              min={1}
              step={1}
              required
              value={draft.instances}
              onChange={(event) => set({ instances: event.target.value })}
            />
          </Field>
          <Field
            label={t`Term`}
            htmlFor={ids.term}
            error={fieldMessageOf(save.error, "interval") ?? fieldMessageOf(save.error, "perpetual")}
          >
            <Select
              id={ids.term}
              value={draft.term}
              onChange={(event) => set({ term: event.target.value as Draft["term"] })}
            >
              <option value="">{t`One purchase, no renewal`}</option>
              {INTERVALS.map((interval) => (
                <option key={interval} value={interval}>
                  {labels.interval[interval]}
                </option>
              ))}
              <option value="perpetual">{t`Perpetual`}</option>
            </Select>
          </Field>
        </div>
        <Field
          label={t`Support level`}
          htmlFor={ids.support}
          error={fieldMessageOf(save.error, "supportLevelKey")}
          hint={t`Optional. The key of a support level of the product.`}
        >
          <Input
            id={ids.support}
            autoComplete="off"
            spellCheck={false}
            maxLength={63}
            value={draft.supportLevelKey}
            onChange={(event) => set({ supportLevelKey: event.target.value })}
          />
        </Field>
        <Field
          label={t`Checkout URL`}
          htmlFor={ids.url}
          error={fieldMessageOf(save.error, "checkoutUrl")}
          hint={t`Optional. The store shows Buy with this link when Stripe checkout is off.`}
        >
          <Input
            id={ids.url}
            type="url"
            autoComplete="off"
            maxLength={2000}
            placeholder="https://"
            value={draft.checkoutUrl}
            onChange={(event) => set({ checkoutUrl: event.target.value })}
          />
        </Field>
        <Checkbox
          label={t`Issue licenses for this mapping`}
          checked={draft.enabled}
          onChange={(event) => set({ enabled: event.target.checked })}
        />
        <FormError error={save.error} />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" onClick={onClose}>
            <Trans>Cancel</Trans>
          </Button>
          <Button type="submit" isLoading={save.isPending}>
            <Trans>Save</Trans>
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

export function MappingsPanel({ provider, canEdit }: { provider: PaymentProvider; canEdit: boolean }) {
  const canEditOn = useCanOn();
  const { t } = useLingui();
  const [mode] = useMode();
  const vendorId = useVendorId();
  const queryClient = useQueryClient();
  const labels = useProviderLabels();
  const mappings = useInfiniteQuery(mappingsQuery(mode, provider.id));
  const products = useQuery(productsQuery(vendorId));
  const items = itemsOf(mappings.data);
  const [editing, setEditing] = useState<ProviderMapping | null | undefined>(undefined);
  const [removing, setRemoving] = useState<ProviderMapping | null>(null);
  const remove = useMutation({
    mutationFn: (mapping: ProviderMapping) => api("DELETE", `/v1/providers/${provider.id}/mappings/${mapping.id}`),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: PROVIDERS_KEY });
      setRemoving(null);
    },
  });
  const productName = (id: string) => products.data?.find((product) => product.id === id)?.name ?? id;
  const termLabel = (mapping: ProviderMapping) => {
    if (mapping.perpetual) {
      return t`Perpetual`;
    }
    return mapping.interval ? labels.interval[mapping.interval] : t`One purchase`;
  };
  return (
    <section className="mt-8 flex flex-col gap-3" aria-labelledby={`mappings-${provider.id}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id={`mappings-${provider.id}`} className="font-semibold text-base">
          <Trans>Mappings of {provider.accountLabel}</Trans>
        </h2>
        {canEdit && provider.status !== "deleted" && (
          <Button size="sm" onClick={() => setEditing(null)}>
            <Trans>Add mapping</Trans>
          </Button>
        )}
      </div>
      <Table label={t`Mappings of ${provider.accountLabel}`}>
        <TableHead>
          <tr>
            <Th>
              <Trans>Provider reference</Trans>
            </Th>
            <Th>
              <Trans>Product</Trans>
            </Th>
            <Th>
              <Trans>Term</Trans>
            </Th>
            <Th>
              <Trans>Instances</Trans>
            </Th>
            <Th>
              <Trans>State</Trans>
            </Th>
            <Th align="end">
              <span className="sr-only">
                <Trans>Actions</Trans>
              </span>
            </Th>
          </tr>
        </TableHead>
        <tbody>
          <TableState
            columns={6}
            isLoading={mappings.isPending}
            error={mappings.error}
            isEmpty={items.length === 0}
            emptyIcon={Waypoints}
            emptyTitle={t`No mappings yet`}
            emptyDescription={t`Payments of a provider product with no mapping are kept as unmapped and apply once you map it.`}
          />
          {items.map((mapping) => {
            const actions: RowAction[] =
              canEdit && canEditOn("products:manage", mapping.productId)
                ? [
                    { label: t`Edit`, icon: Pencil, onSelect: () => setEditing(mapping) },
                    { label: t`Delete`, icon: Trash2, isDestructive: true, onSelect: () => setRemoving(mapping) },
                  ]
                : [];
            return (
              <TableRow key={mapping.id}>
                <Td>
                  <span translate="no" className="font-medium">
                    {mapping.externalRef}
                  </span>
                </Td>
                <Td className="text-sm">{productName(mapping.productId)}</Td>
                <Td className="text-muted-foreground text-sm">{termLabel(mapping)}</Td>
                <Td className="text-sm tabular-nums">{mapping.instances}</Td>
                <Td>
                  <Badge tone={mapping.enabled ? "success" : "neutral"} hasGlyph>
                    {mapping.enabled ? t`Issuing` : t`Paused`}
                  </Badge>
                </Td>
                <Td align="end">
                  <RowActions label={t`Actions for ${mapping.externalRef}`} actions={actions} />
                </Td>
              </TableRow>
            );
          })}
        </tbody>
      </Table>
      <LoadMore list={mappings} />
      {editing !== undefined && (
        <MappingDialog
          key={editing?.id ?? "new"}
          provider={provider}
          mapping={editing}
          open
          onClose={() => setEditing(undefined)}
        />
      )}
      <ConfirmDialog
        open={removing !== null}
        onClose={() => setRemoving(null)}
        title={t`Delete this mapping?`}
        description={t`Licenses already issued stay as they are. New payments of this provider product are kept as unmapped.`}
        confirmLabel={t`Delete`}
        isPending={remove.isPending}
        error={remove.error}
        onConfirm={() => removing && remove.mutate(removing)}
      />
    </section>
  );
}
