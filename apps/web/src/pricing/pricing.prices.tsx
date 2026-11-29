import { Trans, useLingui } from "@lingui/react/macro";
import { formatMoney, parseMoney, toDecimalString } from "@marquekey/platform/money";
import { fieldMessageOf } from "@marquekey/ui/api-error.ts";
import { Badge } from "@marquekey/ui/badge.tsx";
import { Button } from "@marquekey/ui/button.tsx";
import { Dialog } from "@marquekey/ui/dialog.tsx";
import { Field, FormError } from "@marquekey/ui/form.tsx";
import { Select } from "@marquekey/ui/select.tsx";
import { Table, TableHead, TableRow, TableState, Td, Th } from "@marquekey/ui/table.tsx";
import { useInfiniteQuery } from "@tanstack/react-query";
import { Tag } from "lucide-react";
import { useId, useState } from "react";
import { MoneyField } from "../infra/amount-fields.tsx";
import { isAmountInvalid, optionalAmount } from "../infra/amounts.ts";
import { useCan, useSubject } from "../infra/can.ts";
import { LoadMore } from "../infra/load-more.tsx";
import { itemsOf, useAllItems } from "../infra/paged.ts";
import { useNames } from "../licenses/licenses.names.tsx";
import { featuresQuery } from "../products/products.queries.ts";
import { useArchive, useSave } from "./pricing.archive.ts";
import { type Price, pricesQuery } from "./pricing.queries.ts";

function PriceDialog({
  productId,
  currency,
  price,
  onClose,
}: {
  productId: string;
  currency: string;
  price: Price | "new" | null;
  onClose: () => void;
}) {
  const { t } = useLingui();
  const canManage = useCan("store:manage");
  const { isReseller } = useSubject();
  const names = useNames();
  const features = useAllItems(featuresQuery(productId)).items.filter((item) => !item.archivedAt);
  const ids = { kind: useId(), target: useId(), monthly: useId(), once: useId() };
  const existing = price === "new" || price === null ? null : price;
  const [kind, setKind] = useState<Price["kind"]>(existing?.kind ?? "plan");
  const [planId, setPlanId] = useState(existing?.planId ?? "");
  const [featureKey, setFeatureKey] = useState(existing?.featureKey ?? "");
  const [monthly, setMonthly] = useState(toDecimalString(existing?.monthlyAmount ?? null, currency));
  const [once, setOnce] = useState(toDecimalString(existing?.onceAmount ?? null, currency));
  const save = useSave("/v1/prices", onClose);
  const plans = names.plans.filter((plan) => plan.productId === productId && !plan.archivedAt && !plan.isSystem);
  const monthlyAmount = monthly.trim() === "" ? 0 : parseMoney(monthly, currency);
  const isInvalid = isAmountInvalid(monthly, currency) || isAmountInvalid(once, currency);
  return (
    <Dialog
      open={price !== null}
      onClose={onClose}
      title={existing ? t`Edit price` : t`Add a price`}
      description={t`Amounts are in ${currency.toUpperCase()}.`}
    >
      <form
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          const onceAmount = optionalAmount(once, currency);
          save.mutate({
            id: existing?.id ?? null,
            body: existing
              ? { monthlyAmount, onceAmount }
              : {
                  productId,
                  kind,
                  ...(kind === "plan" ? { planId } : { featureKey }),
                  monthlyAmount,
                  onceAmount,
                },
          });
        }}
      >
        {!existing && (
          <>
            <Field label={t`Applies to`} htmlFor={ids.kind} error={fieldMessageOf(save.error, "kind")}>
              <Select id={ids.kind} value={kind} onChange={(event) => setKind(event.target.value as Price["kind"])}>
                <option value="plan">{t`A plan`}</option>
                {!isReseller && <option value="feature">{t`A feature`}</option>}
              </Select>
            </Field>
            {kind === "plan" ? (
              <Field label={t`Plan`} htmlFor={ids.target} error={fieldMessageOf(save.error, "planId")}>
                <Select
                  id={ids.target}
                  required
                  isSearchable
                  value={planId}
                  onChange={(e) => setPlanId(e.target.value)}
                >
                  <option value="">{t`Choose a plan`}</option>
                  {plans.map((plan) => (
                    <option key={plan.id} value={plan.id}>
                      {plan.name}
                    </option>
                  ))}
                </Select>
              </Field>
            ) : (
              <Field label={t`Feature`} htmlFor={ids.target} error={fieldMessageOf(save.error, "featureKey")}>
                <Select
                  id={ids.target}
                  required
                  isSearchable
                  value={featureKey}
                  onChange={(e) => setFeatureKey(e.target.value)}
                >
                  <option value="">{t`Choose a feature`}</option>
                  {features.map((feature) => (
                    <option key={feature.id} value={feature.code}>
                      {feature.code}
                    </option>
                  ))}
                </Select>
              </Field>
            )}
          </>
        )}
        <div className="grid gap-4 sm:grid-cols-2">
          <MoneyField
            id={ids.monthly}
            label={t`Per month`}
            currency={currency}
            required
            value={monthly}
            onChange={setMonthly}
          />
          <MoneyField
            id={ids.once}
            label={t`Perpetual, paid once`}
            hint={t`Empty means it is not sold as perpetual.`}
            currency={currency}
            value={once}
            onChange={setOnce}
          />
        </div>
        <FormError error={save.error} />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" onClick={onClose}>
            <Trans>Cancel</Trans>
          </Button>
          <Button type="submit" disabled={!canManage || isInvalid} isLoading={save.isPending}>
            <Trans>Save price</Trans>
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

export function PricesTab({ productId, currency }: { productId: string; currency: string }) {
  const { t, i18n } = useLingui();
  const canManage = useCan("store:manage");
  const names = useNames();
  const prices = useInfiniteQuery(pricesQuery(productId));
  const items = itemsOf(prices.data);
  const [editing, setEditing] = useState<Price | "new" | null>(null);
  const archive = useArchive("/v1/prices");
  return (
    <div className="flex flex-col gap-4">
      {canManage && (
        <Button className="self-start" onClick={() => setEditing("new")}>
          <Trans>Add a price</Trans>
        </Button>
      )}
      <FormError error={archive.error} />
      <Table label={t`Prices`}>
        <TableHead>
          <tr>
            <Th>
              <Trans>Applies to</Trans>
            </Th>
            <Th align="end">
              <Trans>Per month</Trans>
            </Th>
            <Th align="end">
              <Trans>Paid once</Trans>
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
            columns={5}
            isLoading={prices.isPending}
            error={prices.error}
            isEmpty={items.length === 0}
            emptyIcon={Tag}
            emptyTitle={t`No prices yet`}
            emptyDescription={t`Price a plan or a feature so the store can quote it.`}
          />
          {items.map((price) => (
            <TableRow key={price.id}>
              <Td className="break-words font-medium">
                {price.kind === "plan" ? names.plan(price.planId ?? "") : (price.featureKey ?? "")}
                <span className="ml-2 font-normal text-muted-foreground text-xs">
                  {price.kind === "plan" ? t`Plan` : t`Feature`}
                </span>
              </Td>
              <Td align="end" className="whitespace-nowrap tabular-nums">
                {formatMoney(price.monthlyAmount, currency, i18n.locale)}
              </Td>
              <Td align="end" className="whitespace-nowrap tabular-nums">
                {price.onceAmount === null ? "-" : formatMoney(price.onceAmount, currency, i18n.locale)}
              </Td>
              <Td>
                <Badge tone={price.archivedAt ? "neutral" : "success"} hasGlyph>
                  {price.archivedAt ? t`Archived` : t`Active`}
                </Badge>
              </Td>
              <Td align="end" className="whitespace-nowrap">
                {canManage && (
                  <>
                    {!price.archivedAt && (
                      <Button variant="ghost" size="sm" onClick={() => setEditing(price)}>
                        <Trans>Edit</Trans>
                      </Button>
                    )}
                    <Button variant="ghost" size="sm" onClick={() => archive.mutate(price)}>
                      {price.archivedAt ? <Trans>Restore</Trans> : <Trans>Archive</Trans>}
                    </Button>
                  </>
                )}
              </Td>
            </TableRow>
          ))}
        </tbody>
      </Table>
      <LoadMore list={prices} />
      <PriceDialog
        key={typeof editing === "object" ? (editing?.id ?? "closed") : (editing ?? "closed")}
        productId={productId}
        currency={currency}
        price={editing}
        onClose={() => setEditing(null)}
      />
    </div>
  );
}
