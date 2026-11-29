import { Trans, useLingui } from "@lingui/react/macro";
import { fieldMessageOf } from "@marquekey/ui/api-error.ts";
import { Badge } from "@marquekey/ui/badge.tsx";
import { Button } from "@marquekey/ui/button.tsx";
import { ConfirmDialog } from "@marquekey/ui/confirm-dialog.tsx";
import { Dialog } from "@marquekey/ui/dialog.tsx";
import { Checkbox, Field, FormError, Input } from "@marquekey/ui/form.tsx";
import { Select } from "@marquekey/ui/select.tsx";
import { Table, TableHead, TableRow, TableState, Td, Th } from "@marquekey/ui/table.tsx";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { PackageOpen } from "lucide-react";
import { useId, useState } from "react";
import { api } from "../infra/api.ts";
import { useCan, useSubject } from "../infra/can.ts";
import { LoadMore } from "../infra/load-more.tsx";
import { itemsOf, useAllItems } from "../infra/paged.ts";
import { useNames } from "../licenses/licenses.names.tsx";
import { useSave } from "./pricing.archive.ts";
import {
  type HiddenReason,
  type Interval,
  PRICING_KEY,
  type StorePlan,
  type StoreTerms,
  storePlansQuery,
  supportLevelsQuery,
} from "./pricing.queries.ts";

const INTERVALS: Interval[] = ["P1M", "P3M", "P6M", "P1Y"];

function useIntervalLabels(): Record<Interval, string> {
  const { t } = useLingui();
  return { P1M: t`1 month`, P3M: t`3 months`, P6M: t`6 months`, P1Y: t`1 year` };
}

function PresetDialog({
  productId,
  preset,
  onClose,
}: {
  productId: string;
  preset: StorePlan | "new" | null;
  onClose: () => void;
}) {
  const { t } = useLingui();
  const canManage = useCan("store:manage");
  const names = useNames();
  const intervals = useIntervalLabels();
  const ids = { plan: useId(), name: useId(), interval: useId(), instances: useId() };
  const existing = preset === "new" || preset === null ? null : preset;
  const [planId, setPlanId] = useState(existing?.planId ?? "");
  const [name, setName] = useState(existing?.nameLabels.en ?? "");
  const [interval, setInterval] = useState<Interval | "">(existing?.defaultInterval ?? "");
  const [instances, setInstances] = useState(String(existing?.defaultInstances ?? 1));
  const [isPublished, setIsPublished] = useState(existing?.isPublished ?? false);
  const [isContactOnly, setIsContactOnly] = useState(existing?.contactSalesOnly ?? false);
  const save = useSave("/v1/store-plans", onClose);
  const plans = names.plans.filter((plan) => plan.productId === productId && !plan.archivedAt && !plan.isSystem);
  return (
    <Dialog
      open={preset !== null}
      onClose={onClose}
      title={existing ? t`Edit preset` : t`Add a preset`}
      description={t`A preset is a plan the store shows to customers, with its own name.`}
    >
      <form
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          const common = {
            nameLabels: { ...existing?.nameLabels, en: name.trim() },
            defaultInterval: interval === "" ? null : interval,
            defaultInstances: Number(instances),
            isPublished,
            contactSalesOnly: isContactOnly,
          };
          save.mutate({ id: existing?.id ?? null, body: existing ? common : { productId, planId, ...common } });
        }}
      >
        {!existing && (
          <Field label={t`Plan`} htmlFor={ids.plan} error={fieldMessageOf(save.error, "planId")}>
            <Select id={ids.plan} required isSearchable value={planId} onChange={(e) => setPlanId(e.target.value)}>
              <option value="">{t`Choose a plan`}</option>
              {plans.map((plan) => (
                <option key={plan.id} value={plan.id}>
                  {plan.name}
                </option>
              ))}
            </Select>
          </Field>
        )}
        <Field label={t`Name in the store`} htmlFor={ids.name} error={fieldMessageOf(save.error, "nameLabels.en")}>
          <Input id={ids.name} required value={name} onChange={(event) => setName(event.target.value)} />
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={t`Default period`} htmlFor={ids.interval} error={fieldMessageOf(save.error, "defaultInterval")}>
            <Select id={ids.interval} value={interval} onChange={(e) => setInterval(e.target.value as Interval | "")}>
              <option value="">{t`No default`}</option>
              {INTERVALS.map((key) => (
                <option key={key} value={key}>
                  {intervals[key]}
                </option>
              ))}
            </Select>
          </Field>
          <Field
            label={t`Default instances`}
            htmlFor={ids.instances}
            error={fieldMessageOf(save.error, "defaultInstances")}
          >
            <Input
              id={ids.instances}
              required
              inputMode="numeric"
              autoComplete="off"
              value={instances}
              onChange={(event) => setInstances(event.target.value)}
            />
          </Field>
        </div>
        <Checkbox
          label={t`Published in the store`}
          checked={isPublished}
          onChange={(event) => setIsPublished(event.target.checked)}
        />
        <Checkbox
          label={t`Contact sales only: show "Contact sales" instead of "Buy"`}
          checked={isContactOnly}
          onChange={(event) => setIsContactOnly(event.target.checked)}
        />
        <FormError error={save.error} />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" onClick={onClose}>
            <Trans>Cancel</Trans>
          </Button>
          <Button type="submit" disabled={!canManage} isLoading={save.isPending}>
            <Trans>Save preset</Trans>
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function TermsDialog({ preset, onClose }: { preset: StorePlan | null; onClose: () => void }) {
  const { t } = useLingui();
  const intervals = useIntervalLabels();
  const planId = preset?.planId ?? "";
  const terms = useQuery({
    queryKey: [...PRICING_KEY, "terms", planId],
    queryFn: () => api<StoreTerms>("GET", `/v1/plans/${planId}/store-terms`),
    enabled: preset !== null,
  });
  return (
    <Dialog
      open={preset !== null}
      onClose={onClose}
      title={t`Commercial terms`}
      description={t`What the store promises on this plan: offline activation, included support and instances for perpetual licenses.`}
    >
      {terms.data ? (
        <TermsForm key={planId} planId={planId} terms={terms.data} intervals={intervals} onClose={onClose} />
      ) : (
        <FormError error={terms.error} />
      )}
    </Dialog>
  );
}

function TermsForm({
  planId,
  terms,
  intervals,
  onClose,
}: {
  planId: string;
  terms: StoreTerms;
  intervals: Record<Interval, string>;
  onClose: () => void;
}) {
  const { t } = useLingui();
  const canManage = useCan("store:manage");
  const { isReseller } = useSubject();
  const ids = { min: useId(), support: useId(), instances: useId() };
  const queryClient = useQueryClient();
  const productId = useNames().plans.find((plan) => plan.id === planId)?.productId ?? "";
  const levels = useAllItems({ ...supportLevelsQuery(productId), enabled: !isReseller }).items.filter(
    (level) => !level.archivedAt,
  );
  const [allowsOffline, setAllowsOffline] = useState(terms.allowsOffline);
  const [minInterval, setMinInterval] = useState<Interval | "">(terms.offlineMinInterval ?? "");
  const [support, setSupport] = useState(terms.includedSupportLevel ?? "");
  const [instances, setInstances] = useState(
    terms.perpetualIncludedInstances === null ? "" : String(terms.perpetualIncludedInstances),
  );
  const save = useMutation({
    mutationFn: () =>
      api<StoreTerms>("PUT", `/v1/plans/${planId}/store-terms`, {
        allowsOffline,
        offlineMinInterval: allowsOffline && minInterval !== "" ? minInterval : null,
        includedSupportLevel: isReseller || support === "" ? null : support,
        perpetualIncludedInstances: instances.trim() === "" ? null : Number(instances),
      }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: PRICING_KEY });
      onClose();
    },
  });
  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        save.mutate();
      }}
    >
      <fieldset disabled={!canManage} className="m-0 flex min-w-0 flex-col gap-4 border-0 p-0">
        <Checkbox
          label={t`Customers can activate offline`}
          checked={allowsOffline}
          onChange={(event) => setAllowsOffline(event.target.checked)}
        />
        {allowsOffline && (
          <Field label={t`Shortest period that includes offline`} htmlFor={ids.min}>
            <Select id={ids.min} value={minInterval} onChange={(e) => setMinInterval(e.target.value as Interval | "")}>
              <option value="">{t`Any period`}</option>
              {INTERVALS.map((key) => (
                <option key={key} value={key}>
                  {intervals[key]}
                </option>
              ))}
            </Select>
          </Field>
        )}
        {!isReseller && (
          <Field label={t`Included support level`} htmlFor={ids.support}>
            <Select id={ids.support} value={support} onChange={(event) => setSupport(event.target.value)}>
              <option value="">{t`Lowest level`}</option>
              {levels.map((level) => (
                <option key={level.id} value={level.slug}>
                  {level.labels.en ?? level.slug}
                </option>
              ))}
            </Select>
          </Field>
        )}
        <Field
          label={t`Instances included in a perpetual license`}
          htmlFor={ids.instances}
          error={fieldMessageOf(save.error, "perpetualIncludedInstances")}
        >
          <Input
            id={ids.instances}
            inputMode="numeric"
            autoComplete="off"
            value={instances}
            onChange={(event) => setInstances(event.target.value)}
          />
        </Field>
      </fieldset>
      <FormError error={save.error} />
      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" onClick={onClose}>
          <Trans>Cancel</Trans>
        </Button>
        {canManage && (
          <Button type="submit" isLoading={save.isPending}>
            <Trans>Save terms</Trans>
          </Button>
        )}
      </div>
    </form>
  );
}

export function PresetsTab({ productId }: { productId: string }) {
  const { t } = useLingui();
  const canManage = useCan("store:manage");
  const names = useNames();
  const queryClient = useQueryClient();
  const presets = useInfiniteQuery(storePlansQuery(productId));
  const items = itemsOf(presets.data);
  const [editing, setEditing] = useState<StorePlan | "new" | null>(null);
  const [termsOf, setTermsOf] = useState<StorePlan | null>(null);
  const [removing, setRemoving] = useState<StorePlan | null>(null);
  const hidden: Record<HiddenReason, string> = {
    draft: t`Not published`,
    plan_archived: t`The plan is archived`,
    model_off: t`The presets model is off`,
    not_priced: t`Has no price`,
  };
  const remove = useMutation({
    mutationFn: (preset: StorePlan) => api("DELETE", `/v1/store-plans/${preset.id}`),
    onSuccess: async () => {
      setRemoving(null);
      await queryClient.invalidateQueries({ queryKey: PRICING_KEY });
    },
  });
  return (
    <div className="flex flex-col gap-4">
      {canManage && (
        <Button className="self-start" onClick={() => setEditing("new")}>
          <Trans>Add a preset</Trans>
        </Button>
      )}
      <Table label={t`Presets`}>
        <TableHead>
          <tr>
            <Th>
              <Trans>Preset</Trans>
            </Th>
            <Th>
              <Trans>Plan</Trans>
            </Th>
            <Th>
              <Trans>In the store</Trans>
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
            columns={4}
            isLoading={presets.isPending}
            error={presets.error}
            isEmpty={items.length === 0}
            emptyIcon={PackageOpen}
            emptyTitle={t`No presets yet`}
            emptyDescription={t`Publish at least one preset with a price before turning on the store.`}
          />
          {items.map((preset) => (
            <TableRow key={preset.id}>
              <Td className="break-words font-medium">
                {preset.nameLabels.en ?? preset.id}
                {preset.contactSalesOnly && (
                  <Badge className="ml-2" tone="neutral">
                    <Trans>Contact sales</Trans>
                  </Badge>
                )}
              </Td>
              <Td className="break-words">{names.plan(preset.planId)}</Td>
              <Td>
                {preset.isShownInStore ? (
                  <Badge tone="success" hasGlyph>
                    <Trans>Shown</Trans>
                  </Badge>
                ) : (
                  <Badge tone="warning" hasGlyph>
                    {preset.hiddenReason ? hidden[preset.hiddenReason] : t`Hidden`}
                  </Badge>
                )}
              </Td>
              <Td align="end" className="whitespace-nowrap">
                <Button variant="ghost" size="sm" onClick={() => setTermsOf(preset)}>
                  {canManage ? <Trans>Terms</Trans> : <Trans>View terms</Trans>}
                </Button>
                {canManage && (
                  <>
                    <Button variant="ghost" size="sm" onClick={() => setEditing(preset)}>
                      <Trans>Edit</Trans>
                    </Button>
                    <Button variant="ghost" size="sm" onClick={() => setRemoving(preset)}>
                      <Trans>Delete</Trans>
                    </Button>
                  </>
                )}
              </Td>
            </TableRow>
          ))}
        </tbody>
      </Table>
      <LoadMore list={presets} />
      <PresetDialog
        key={typeof editing === "object" ? (editing?.id ?? "closed") : (editing ?? "closed")}
        productId={productId}
        preset={editing}
        onClose={() => setEditing(null)}
      />
      <TermsDialog preset={termsOf} onClose={() => setTermsOf(null)} />
      <ConfirmDialog
        open={removing !== null}
        onClose={() => setRemoving(null)}
        title={t`Delete this preset?`}
        description={t`The store stops showing it. Licenses already sold keep their terms.`}
        confirmLabel={t`Delete preset`}
        onConfirm={() => removing && remove.mutate(removing)}
        isPending={remove.isPending}
        error={remove.error}
      />
    </div>
  );
}
