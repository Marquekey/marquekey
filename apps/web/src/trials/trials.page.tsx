import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import type { Permission } from "@marquekey/platform/roles";
import { fieldMessageOf } from "@marquekey/ui/api-error.ts";
import { Badge } from "@marquekey/ui/badge.tsx";
import { Button } from "@marquekey/ui/button.tsx";
import { Dialog } from "@marquekey/ui/dialog.tsx";
import { Field, FormError, Input } from "@marquekey/ui/form.tsx";
import { formatDate } from "@marquekey/ui/format.ts";
import { PageHeader } from "@marquekey/ui/page-header.tsx";
import { Select } from "@marquekey/ui/select.tsx";
import { Table, TableHead, TableRow, TableState, Td, Th } from "@marquekey/ui/table.tsx";
import { useInfiniteQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Hourglass } from "lucide-react";
import { useId, useState } from "react";
import { activeCustomersQuery } from "../customers/customers.queries.ts";
import { parseCount } from "../infra/amounts.ts";
import { api } from "../infra/api.ts";
import { useCan, useCanOn } from "../infra/can.ts";
import { LoadMore } from "../infra/load-more.tsx";
import { itemsOf } from "../infra/paged.ts";
import type { NavEntry } from "../infra/pages.ts";
import { useProductScope } from "../infra/product-scope.ts";
import { SearchSelect } from "../infra/search-select.tsx";
import { SecretShownOnce } from "../infra/secret-shown-once.tsx";
import { CustomerName, useNames } from "../licenses/licenses.names.tsx";
import { TRIALS_KEY, type Trial, type TrialState, trialState, trialsQuery } from "./trials.queries.ts";

export const route = "/sales/trials";

export const permission: Permission = "licenses:manage";

export const nav: NavEntry = { section: "sales", label: msg`Trials`, icon: Hourglass };

const STATE_TONE = { active: "success", converted: "neutral", ended: "neutral" } as const;
const SECONDS_PER_DAY = 86_400;
const MAX_EXTENSION_DAYS = 730;

function StartDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const canManage = useCan("licenses:manage");
  const { t } = useLingui();
  const productId = useProductScope();
  const queryClient = useQueryClient();
  const ids = { customer: useId() };
  const [customerId, setCustomerId] = useState("");
  const start = useMutation({
    mutationFn: () => api<{ licenseKey: string }>("POST", "/v1/trials", { productId, customerId }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: TRIALS_KEY }),
  });
  const close = () => {
    setCustomerId("");
    start.reset();
    onClose();
  };
  return (
    <Dialog
      open={open}
      onClose={close}
      title={t`Start a trial`}
      description={t`Creates a trial license with the trial plan and length of this product.`}
    >
      {start.data ? (
        <div className="flex flex-col gap-4">
          <SecretShownOnce
            label={t`License key`}
            value={start.data.licenseKey}
            description={<Trans>Copy it now: it cannot be shown again.</Trans>}
          />
          <Button className="self-end" onClick={close}>
            <Trans>Done</Trans>
          </Button>
        </div>
      ) : (
        <form
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            start.mutate();
          }}
        >
          <Field label={t`Customer`} htmlFor={ids.customer} error={fieldMessageOf(start.error, "customerId")}>
            <SearchSelect
              id={ids.customer}
              isRequired
              query={activeCustomersQuery}
              value={customerId}
              onChange={setCustomerId}
              optionLabel={(item) => item.name}
              placeholder={t`Choose a customer`}
              searchLabel={t`Search customers`}
            />
          </Field>
          <FormError error={start.error} />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={close}>
              <Trans>Cancel</Trans>
            </Button>
            <Button type="submit" disabled={!canManage} isLoading={start.isPending}>
              <Trans>Start trial</Trans>
            </Button>
          </div>
        </form>
      )}
    </Dialog>
  );
}

function ExtendDialog({ trial, onClose }: { trial: Trial | null; onClose: () => void }) {
  const canManage = useCan("licenses:manage", "write", "mode", trial?.productId ?? null);
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const ids = { days: useId() };
  const [days, setDays] = useState("7");
  const [isSubmitted, setIsSubmitted] = useState(false);
  const parsedDays = parseCount(days);
  const validDays = parsedDays !== null && parsedDays >= 1 && parsedDays <= MAX_EXTENSION_DAYS ? parsedDays : null;
  const isDaysInvalid = (isSubmitted || days.trim() !== "") && validDays === null;
  const extend = useMutation({
    mutationFn: (count: number) =>
      api("POST", `/v1/trials/${trial?.id ?? ""}/extend`, { seconds: count * SECONDS_PER_DAY }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: TRIALS_KEY });
      onClose();
    },
  });
  return (
    <Dialog
      open={trial !== null}
      onClose={onClose}
      title={t`Extend this trial`}
      description={t`The new time counts from the later of now and the current end. There is a limit to the total sales extension.`}
    >
      <form
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          setIsSubmitted(true);
          if (validDays !== null) {
            extend.mutate(validDays);
          }
        }}
      >
        <Field
          label={t`Days to add`}
          htmlFor={ids.days}
          error={isDaysInvalid ? t`Write a whole number of days from 1 to ${MAX_EXTENSION_DAYS}, like 7.` : undefined}
        >
          <Input
            id={ids.days}
            name="days"
            aria-required="true"
            inputMode="numeric"
            autoComplete="off"
            value={days}
            onChange={(event) => setDays(event.target.value)}
          />
        </Field>
        <FormError error={extend.error} />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" onClick={onClose}>
            <Trans>Cancel</Trans>
          </Button>
          <Button type="submit" disabled={!canManage} isLoading={extend.isPending}>
            <Trans>Extend</Trans>
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function ConvertDialog({ trial, onClose }: { trial: Trial | null; onClose: () => void }) {
  const canManage = useCan("licenses:manage", "write", "mode", trial?.productId ?? null);
  const { t } = useLingui();
  const names = useNames();
  const queryClient = useQueryClient();
  const ids = { plan: useId(), ends: useId() };
  const [planId, setPlanId] = useState("");
  const [endsAt, setEndsAt] = useState("");
  const convert = useMutation({
    mutationFn: () =>
      api("POST", `/v1/trials/${trial?.id ?? ""}/convert`, {
        planId,
        ...(endsAt === "" ? {} : { contractEndsAt: new Date(`${endsAt}T00:00:00Z`).toISOString() }),
      }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: TRIALS_KEY });
      onClose();
    },
  });
  const plans = names.plans.filter(
    (plan) => plan.productId === trial?.productId && !plan.archivedAt && plan.termDefault !== "trial",
  );
  return (
    <Dialog
      open={trial !== null}
      onClose={onClose}
      title={t`Convert to a sales license`}
      description={t`Keeps the same key and activations. The plan sets the term.`}
    >
      <form
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          convert.mutate();
        }}
      >
        <Field label={t`Plan`} htmlFor={ids.plan} error={fieldMessageOf(convert.error, "planId")}>
          <Select id={ids.plan} required isSearchable value={planId} onChange={(e) => setPlanId(e.target.value)}>
            <option value="">{t`Choose a plan`}</option>
            {plans.map((plan) => (
              <option key={plan.id} value={plan.id}>
                {plan.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field
          label={t`Contract ends`}
          htmlFor={ids.ends}
          error={fieldMessageOf(convert.error, "contractEndsAt")}
          hint={t`Only for fixed terms. Empty uses the end of the trial.`}
        >
          <Input id={ids.ends} type="date" value={endsAt} onChange={(event) => setEndsAt(event.target.value)} />
        </Field>
        <FormError error={convert.error} />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" onClick={onClose}>
            <Trans>Cancel</Trans>
          </Button>
          <Button type="submit" disabled={!canManage} isLoading={convert.isPending}>
            <Trans>Convert</Trans>
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

export function Page() {
  const { t } = useLingui();
  const productId = useProductScope();
  const canManageLicenses = useCan("licenses:manage");
  const canManageOn = useCanOn();
  const trials = useInfiniteQuery(trialsQuery(productId));
  const items = itemsOf(trials.data);
  const [isStarting, setIsStarting] = useState(false);
  const [extending, setExtending] = useState<Trial | null>(null);
  const [converting, setConverting] = useState<Trial | null>(null);
  const states: Record<TrialState, string> = { active: t`Active`, converted: t`Converted`, ended: t`Ended` };
  const sources: Record<string, string> = {
    store: t`Store`,
    instance: t`From the product`,
    sales: t`Sales`,
  };
  return (
    <>
      <title>{t`Trials`}</title>
      <PageHeader
        icon={Hourglass}
        title={t`Trials`}
        description={t`Trial licenses from the store, from your product and from sales. Extend one or convert it to a paid license.`}
        actions={
          canManageLicenses && productId !== null ? (
            <Button onClick={() => setIsStarting(true)}>
              <Trans>Start a trial</Trans>
            </Button>
          ) : undefined
        }
      />
      <Table label={t`Trials`}>
        <TableHead>
          <tr>
            <Th>
              <Trans>Customer</Trans>
            </Th>
            <Th>
              <Trans>Source</Trans>
            </Th>
            <Th>
              <Trans>Ends</Trans>
            </Th>
            <Th>
              <Trans>Status</Trans>
            </Th>
            <Th>
              <Trans>License</Trans>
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
            isLoading={trials.isPending}
            error={trials.error}
            isEmpty={items.length === 0}
            emptyIcon={Hourglass}
            emptyTitle={t`No trials yet`}
            emptyDescription={t`Trials appear here when a customer or your sales team starts one.`}
          />
          {items.map((trial) => {
            const state = trialState(trial);
            return (
              <TableRow key={trial.id}>
                <Td className="break-words font-medium">
                  <Link to={`/customers/${trial.customerId}`} className="underline-offset-4 hover:underline">
                    <CustomerName id={trial.customerId} />
                  </Link>
                </Td>
                <Td className="whitespace-nowrap text-muted-foreground">{sources[trial.source] ?? trial.source}</Td>
                <Td className="whitespace-nowrap">{formatDate(trial.endsAt)}</Td>
                <Td>
                  <Badge tone={STATE_TONE[state]} hasGlyph>
                    {states[state]}
                  </Badge>
                </Td>
                <Td>
                  <Link to={`/licenses/${trial.licenseId}`} className="underline-offset-4 hover:underline">
                    <Trans>Open</Trans>
                  </Link>
                </Td>
                <Td align="end" className="whitespace-nowrap">
                  {canManageOn("licenses:manage", trial.productId) && state === "active" && (
                    <>
                      <Button variant="ghost" size="sm" onClick={() => setExtending(trial)}>
                        <Trans>Extend</Trans>
                      </Button>
                      <Button variant="ghost" size="sm" onClick={() => setConverting(trial)}>
                        <Trans>Convert</Trans>
                      </Button>
                    </>
                  )}
                </Td>
              </TableRow>
            );
          })}
        </tbody>
      </Table>
      <LoadMore list={trials} />
      <StartDialog open={isStarting} onClose={() => setIsStarting(false)} />
      <ExtendDialog key={extending?.id ?? "extend"} trial={extending} onClose={() => setExtending(null)} />
      <ConvertDialog key={converting?.id ?? "convert"} trial={converting} onClose={() => setConverting(null)} />
    </>
  );
}
