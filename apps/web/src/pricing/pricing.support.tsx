import { Trans, useLingui } from "@lingui/react/macro";
import { formatMoney, toDecimalString } from "@marquekey/platform/money";
import { fieldMessageOf } from "@marquekey/ui/api-error.ts";
import { Badge } from "@marquekey/ui/badge.tsx";
import { Button } from "@marquekey/ui/button.tsx";
import { Dialog } from "@marquekey/ui/dialog.tsx";
import { Field, FormError, Input } from "@marquekey/ui/form.tsx";
import { Table, TableHead, TableRow, TableState, Td, Th } from "@marquekey/ui/table.tsx";
import { useInfiniteQuery } from "@tanstack/react-query";
import { LifeBuoy } from "lucide-react";
import { useId, useState } from "react";
import { CountField, MoneyField } from "../infra/amount-fields.tsx";
import { isAmountInvalid, optionalAmount, parseCount } from "../infra/amounts.ts";
import { useCan } from "../infra/can.ts";
import { LoadMore } from "../infra/load-more.tsx";
import { itemsOf } from "../infra/paged.ts";
import { useArchive, useSave } from "./pricing.archive.ts";
import { type SupportLevel, supportLevelsQuery } from "./pricing.queries.ts";

function SupportDialog({
  productId,
  currency,
  level,
  onClose,
}: {
  productId: string;
  currency: string;
  level: SupportLevel | "new" | null;
  onClose: () => void;
}) {
  const { t } = useLingui();
  const canManage = useCan("store:manage");
  const ids = { slug: useId(), name: useId(), rank: useId(), monthly: useId() };
  const existing = level === "new" || level === null ? null : level;
  const [slug, setSlug] = useState(existing?.slug ?? "");
  const [name, setName] = useState(existing?.labels.en ?? "");
  const [rank, setRank] = useState(String(existing?.rank ?? 0));
  const [monthly, setMonthly] = useState(toDecimalString(existing?.monthlyAmount ?? null, currency));
  const save = useSave("/v1/support-levels", onClose);
  const isInvalid = isAmountInvalid(monthly, currency) || parseCount(rank) === null;
  return (
    <Dialog
      open={level !== null}
      onClose={onClose}
      title={existing ? t`Edit support level` : t`Add a support level`}
      description={t`A higher rank is better support. Names for other languages come from the template.`}
    >
      <form
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          const common = {
            rank: parseCount(rank),
            labels: { ...existing?.labels, en: name.trim() },
            monthlyAmount: optionalAmount(monthly, currency),
          };
          save.mutate({
            id: existing?.id ?? null,
            body: existing ? common : { productId, slug: slug.trim(), ...common },
          });
        }}
      >
        {!existing && (
          <Field
            label={t`Identifier`}
            htmlFor={ids.slug}
            error={fieldMessageOf(save.error, "slug")}
            hint={t`Lowercase letters, numbers and dashes. It cannot change.`}
          >
            <Input
              id={ids.slug}
              required
              autoComplete="off"
              spellCheck={false}
              value={slug}
              onChange={(event) => setSlug(event.target.value)}
            />
          </Field>
        )}
        <Field label={t`Name`} htmlFor={ids.name} error={fieldMessageOf(save.error, "name")}>
          <Input id={ids.name} required value={name} onChange={(event) => setName(event.target.value)} />
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <CountField id={ids.rank} label={t`Rank`} required value={rank} onChange={setRank} />
          <MoneyField
            id={ids.monthly}
            label={t`Per month`}
            hint={t`Empty means it is not sold.`}
            currency={currency}
            value={monthly}
            onChange={setMonthly}
          />
        </div>
        <FormError error={save.error} />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" onClick={onClose}>
            <Trans>Cancel</Trans>
          </Button>
          <Button type="submit" disabled={!canManage || isInvalid} isLoading={save.isPending}>
            <Trans>Save support level</Trans>
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

export function SupportTab({ productId, currency }: { productId: string; currency: string }) {
  const { t, i18n } = useLingui();
  const canManage = useCan("store:manage");
  const levels = useInfiniteQuery(supportLevelsQuery(productId));
  const items = itemsOf(levels.data).toSorted((a, b) => a.rank - b.rank);
  const [editing, setEditing] = useState<SupportLevel | "new" | null>(null);
  const archive = useArchive("/v1/support-levels");
  return (
    <div className="flex flex-col gap-4">
      {canManage && (
        <Button className="self-start" onClick={() => setEditing("new")}>
          <Trans>Add a support level</Trans>
        </Button>
      )}
      <FormError error={archive.error} />
      <Table label={t`Support levels`}>
        <TableHead>
          <tr>
            <Th>
              <Trans>Level</Trans>
            </Th>
            <Th align="end">
              <Trans>Rank</Trans>
            </Th>
            <Th align="end">
              <Trans>Per month</Trans>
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
            isLoading={levels.isPending}
            error={levels.error}
            isEmpty={items.length === 0}
            emptyIcon={LifeBuoy}
            emptyTitle={t`No support levels yet`}
            emptyDescription={t`Support levels are what customers choose when they buy or renew.`}
          />
          {items.map((level) => (
            <TableRow key={level.id}>
              <Td className="break-words font-medium">
                {level.labels[i18n.locale] ?? level.labels.en ?? level.slug}
                <span className="ml-2 font-normal text-muted-foreground text-xs">{level.slug}</span>
              </Td>
              <Td align="end" className="tabular-nums">
                {level.rank}
              </Td>
              <Td align="end" className="whitespace-nowrap tabular-nums">
                {level.monthlyAmount === null ? "-" : formatMoney(level.monthlyAmount, currency, i18n.locale)}
              </Td>
              <Td>
                <Badge tone={level.archivedAt ? "neutral" : "success"} hasGlyph>
                  {level.archivedAt ? t`Archived` : t`Active`}
                </Badge>
              </Td>
              <Td align="end" className="whitespace-nowrap">
                {canManage && (
                  <>
                    {!level.archivedAt && (
                      <Button variant="ghost" size="sm" onClick={() => setEditing(level)}>
                        <Trans>Edit</Trans>
                      </Button>
                    )}
                    <Button variant="ghost" size="sm" onClick={() => archive.mutate(level)}>
                      {level.archivedAt ? <Trans>Restore</Trans> : <Trans>Archive</Trans>}
                    </Button>
                  </>
                )}
              </Td>
            </TableRow>
          ))}
        </tbody>
      </Table>
      <LoadMore list={levels} />
      <SupportDialog
        key={typeof editing === "object" ? (editing?.id ?? "closed") : (editing ?? "closed")}
        productId={productId}
        currency={currency}
        level={editing}
        onClose={() => setEditing(null)}
      />
    </div>
  );
}
