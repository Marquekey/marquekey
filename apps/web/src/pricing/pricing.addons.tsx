import { Trans, useLingui } from "@lingui/react/macro";
import { formatMoney, toDecimalString } from "@marquekey/platform/money";
import { fieldMessageOf } from "@marquekey/ui/api-error.ts";
import { Badge } from "@marquekey/ui/badge.tsx";
import { Button } from "@marquekey/ui/button.tsx";
import { Dialog } from "@marquekey/ui/dialog.tsx";
import { Field, FormError } from "@marquekey/ui/form.tsx";
import { Select } from "@marquekey/ui/select.tsx";
import { Table, TableHead, TableRow, TableState, Td, Th } from "@marquekey/ui/table.tsx";
import { useInfiniteQuery } from "@tanstack/react-query";
import { Puzzle } from "lucide-react";
import { useId, useState } from "react";
import { CountField, MoneyField } from "../infra/amount-fields.tsx";
import { isAmountInvalid, optionalAmount, parseCount } from "../infra/amounts.ts";
import { useCan } from "../infra/can.ts";
import { LoadMore } from "../infra/load-more.tsx";
import { itemsOf, useAllItems } from "../infra/paged.ts";
import { featuresQuery, limitsQuery } from "../products/products.queries.ts";
import { useArchive, useSave } from "./pricing.archive.ts";
import { type Addon, addonsQuery } from "./pricing.queries.ts";

function AddonDialog({
  productId,
  currency,
  addon,
  onClose,
}: {
  productId: string;
  currency: string;
  addon: Addon | "new" | null;
  onClose: () => void;
}) {
  const { t } = useLingui();
  const canManage = useCan("store:manage");
  const features = useAllItems(featuresQuery(productId)).items.filter((item) => !item.archivedAt);
  const limits = useAllItems(limitsQuery(productId)).items.filter((item) => !item.archivedAt);
  const ids = { kind: useId(), limit: useId(), monthly: useId(), once: useId(), max: useId(), feature: useId() };
  const existing = addon === "new" || addon === null ? null : addon;
  const [kind, setKind] = useState<Addon["kind"]>(existing?.kind ?? "limit");
  const [limitKey, setLimitKey] = useState(existing?.limitKey ?? "");
  const [monthly, setMonthly] = useState(toDecimalString(existing?.unitMonthly ?? null, currency));
  const [once, setOnce] = useState(toDecimalString(existing?.unitOnce ?? null, currency));
  const [maxUnits, setMaxUnits] = useState(String(existing?.maxUnits ?? 1));
  const [requiresFeature, setRequiresFeature] = useState(existing?.requiresFeature ?? "");
  const save = useSave("/v1/addons", onClose);
  const amounts = {
    unitMonthly: optionalAmount(monthly, currency),
    unitOnce: optionalAmount(once, currency),
    maxUnits: parseCount(maxUnits),
    requiresFeature: requiresFeature === "" ? null : requiresFeature,
  };
  const isInvalid = isAmountInvalid(monthly, currency) || isAmountInvalid(once, currency) || amounts.maxUnits === null;
  return (
    <Dialog
      open={addon !== null}
      onClose={onClose}
      title={existing ? t`Edit add-on` : t`Add an add-on`}
      description={t`Extra units a customer can add to a plan. Amounts are in ${currency.toUpperCase()}.`}
    >
      <form
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          save.mutate({
            id: existing?.id ?? null,
            body: existing ? amounts : { productId, kind, ...(kind === "limit" ? { limitKey } : {}), ...amounts },
          });
        }}
      >
        {!existing && (
          <Field label={t`Kind`} htmlFor={ids.kind} error={fieldMessageOf(save.error, "kind")}>
            <Select id={ids.kind} value={kind} onChange={(event) => setKind(event.target.value as Addon["kind"])}>
              <option value="limit">{t`Extra units of a limit`}</option>
              <option value="instances">{t`Extra instances`}</option>
              <option value="support">{t`Support`}</option>
            </Select>
          </Field>
        )}
        {!existing && kind === "limit" && (
          <Field label={t`Limit`} htmlFor={ids.limit} error={fieldMessageOf(save.error, "limitKey")}>
            <Select id={ids.limit} required isSearchable value={limitKey} onChange={(e) => setLimitKey(e.target.value)}>
              <option value="">{t`Choose a limit`}</option>
              {limits.map((limit) => (
                <option key={limit.id} value={limit.code}>
                  {limit.code}
                </option>
              ))}
            </Select>
          </Field>
        )}
        <div className="grid gap-4 sm:grid-cols-2">
          <MoneyField
            id={ids.monthly}
            label={t`Per unit, per month`}
            currency={currency}
            value={monthly}
            onChange={setMonthly}
          />
          <MoneyField
            id={ids.once}
            label={t`Per unit, paid once`}
            currency={currency}
            value={once}
            onChange={setOnce}
          />
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <CountField
            id={ids.max}
            label={t`Most units per purchase`}
            required
            value={maxUnits}
            onChange={setMaxUnits}
          />
          <Field
            label={t`Requires feature`}
            htmlFor={ids.feature}
            error={fieldMessageOf(save.error, "requiresFeature")}
            hint={t`Empty means no requirement.`}
          >
            <Select
              id={ids.feature}
              isSearchable
              value={requiresFeature}
              onChange={(event) => setRequiresFeature(event.target.value)}
            >
              <option value="">{t`None`}</option>
              {features.map((feature) => (
                <option key={feature.id} value={feature.code}>
                  {feature.code}
                </option>
              ))}
            </Select>
          </Field>
        </div>
        <FormError error={save.error} />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" onClick={onClose}>
            <Trans>Cancel</Trans>
          </Button>
          <Button type="submit" disabled={!canManage || isInvalid} isLoading={save.isPending}>
            <Trans>Save add-on</Trans>
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

export function AddonsTab({ productId, currency }: { productId: string; currency: string }) {
  const { t, i18n } = useLingui();
  const canManage = useCan("store:manage");
  const addons = useInfiniteQuery(addonsQuery(productId));
  const items = itemsOf(addons.data);
  const [editing, setEditing] = useState<Addon | "new" | null>(null);
  const archive = useArchive("/v1/addons");
  const kinds: Record<Addon["kind"], string> = {
    limit: t`Limit`,
    instances: t`Instances`,
    support: t`Support`,
  };
  const money = (amount: number | null) => (amount === null ? "-" : formatMoney(amount, currency, i18n.locale));
  return (
    <div className="flex flex-col gap-4">
      {canManage && (
        <Button className="self-start" onClick={() => setEditing("new")}>
          <Trans>Add an add-on</Trans>
        </Button>
      )}
      <FormError error={archive.error} />
      <Table label={t`Add-ons`}>
        <TableHead>
          <tr>
            <Th>
              <Trans>Add-on</Trans>
            </Th>
            <Th align="end">
              <Trans>Per month</Trans>
            </Th>
            <Th align="end">
              <Trans>Paid once</Trans>
            </Th>
            <Th align="end">
              <Trans>Most units</Trans>
            </Th>
            <Th>
              <Trans>Status</Trans>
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
            isLoading={addons.isPending}
            error={addons.error}
            isEmpty={items.length === 0}
            emptyIcon={Puzzle}
            emptyTitle={t`No add-ons yet`}
            emptyDescription={t`Add-ons let customers buy extra units of a limit, more instances or support.`}
          />
          {items.map((addon) => (
            <TableRow key={addon.id}>
              <Td className="break-words font-medium">
                {kinds[addon.kind]}
                {addon.limitKey ? `: ${addon.limitKey}` : ""}
              </Td>
              <Td align="end" className="whitespace-nowrap tabular-nums">
                {money(addon.unitMonthly)}
              </Td>
              <Td align="end" className="whitespace-nowrap tabular-nums">
                {money(addon.unitOnce)}
              </Td>
              <Td align="end" className="tabular-nums">
                {addon.maxUnits}
              </Td>
              <Td>
                <Badge tone={addon.archivedAt ? "neutral" : "success"} hasGlyph>
                  {addon.archivedAt ? t`Archived` : t`Active`}
                </Badge>
              </Td>
              <Td align="end" className="whitespace-nowrap">
                {canManage && (
                  <>
                    {!addon.archivedAt && (
                      <Button variant="ghost" size="sm" onClick={() => setEditing(addon)}>
                        <Trans>Edit</Trans>
                      </Button>
                    )}
                    <Button variant="ghost" size="sm" onClick={() => archive.mutate(addon)}>
                      {addon.archivedAt ? <Trans>Restore</Trans> : <Trans>Archive</Trans>}
                    </Button>
                  </>
                )}
              </Td>
            </TableRow>
          ))}
        </tbody>
      </Table>
      <LoadMore list={addons} />
      <AddonDialog
        key={typeof editing === "object" ? (editing?.id ?? "closed") : (editing ?? "closed")}
        productId={productId}
        currency={currency}
        addon={editing}
        onClose={() => setEditing(null)}
      />
    </div>
  );
}
