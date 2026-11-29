import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { formatMoney, parseMoney } from "@marquekey/platform/money";
import { fieldMessageOf } from "@marquekey/ui/api-error.ts";
import { Badge } from "@marquekey/ui/badge.tsx";
import { Button } from "@marquekey/ui/button.tsx";
import { Field, FormError, Input } from "@marquekey/ui/form.tsx";
import { FormCard, FormSection } from "@marquekey/ui/form-section.tsx";
import { formatDate, formatDateTime, formatNumber } from "@marquekey/ui/format.ts";
import { PageHeader } from "@marquekey/ui/page-header.tsx";
import { LoadingOrError } from "@marquekey/ui/page-state.tsx";
import { Select } from "@marquekey/ui/select.tsx";
import { Table, TableHead, TableRow, TableState, Td, Th } from "@marquekey/ui/table.tsx";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Calculator } from "lucide-react";
import { useId, useState } from "react";
import { api } from "../infra/api.ts";
import type { NavEntry } from "../infra/pages.ts";
import { useReauth } from "../infra/reauth.tsx";
import { useMe } from "../infra/session.ts";
import {
  COST_COMPONENT_NAMES,
  COST_CONSOLE_KEY,
  type CostConsole,
  costConsoleQuery,
  type PlanMarginRow,
} from "./operator.costs.queries.ts";
import { COST_COMPONENT_LABELS, labelOf } from "./operator.labels.ts";

export const route = "/organization/costs";

export const nav: NavEntry = {
  section: "organization",
  label: msg`Costs`,
  icon: Calculator,
  isOperatorOnly: true,
  isCloudOnly: true,
};

const USD = "usd";

function useMoney() {
  const { i18n } = useLingui();
  return (cents: number) => formatMoney(Math.round(cents), USD, i18n.locale);
}

function RuleBadge({ plan }: { plan: PlanMarginRow }) {
  if (plan.meetsRule === null) {
    return <span className="text-muted-foreground text-sm">-</span>;
  }
  return plan.meetsRule ? (
    <Badge tone="success" hasGlyph>
      <Trans>Meets the rule</Trans>
    </Badge>
  ) : (
    <Badge tone="destructive" hasGlyph>
      <Trans>Under the rule</Trans>
    </Badge>
  );
}

function MarginSection({ data }: { data: CostConsole }) {
  const { t } = useLingui();
  const money = useMoney();
  return (
    <FormSection
      title={t`Margin by plan`}
      description={t`The price of each plan against the measured cost of its active license cap and the Stripe fee. The rule asks for at least ${data.minMultiple} times.`}
    >
      <Table label={t`Margin by plan`}>
        <TableHead>
          <tr>
            <Th>
              <Trans>Plan</Trans>
            </Th>
            <Th align="end">
              <Trans>Active license cap</Trans>
            </Th>
            <Th align="end">
              <Trans>Price per month</Trans>
            </Th>
            <Th align="end">
              <Trans>Infrastructure</Trans>
            </Th>
            <Th align="end">
              <Trans>Stripe fee</Trans>
            </Th>
            <Th align="end">
              <Trans>Times</Trans>
            </Th>
            <Th>
              <Trans>Rule</Trans>
            </Th>
          </tr>
        </TableHead>
        <tbody>
          {data.plans.map((plan) => (
            <TableRow key={plan.planKey}>
              <Td translate="no">{plan.name}</Td>
              <Td align="end" className="tabular-nums">
                {formatNumber(plan.maxActiveLicenses)}
              </Td>
              <Td align="end" className="tabular-nums">
                {plan.priceCents === null ? "-" : money(plan.priceCents)}
              </Td>
              <Td align="end" className="tabular-nums">
                {money(plan.infrastructureCents)}
              </Td>
              <Td align="end" className="tabular-nums">
                {money(plan.stripeFeeCents)}
              </Td>
              <Td align="end" className="tabular-nums">
                {plan.multiple === null ? "-" : `${plan.multiple.toFixed(1)}x`}
              </Td>
              <Td>
                <RuleBadge plan={plan} />
              </Td>
            </TableRow>
          ))}
        </tbody>
      </Table>
    </FormSection>
  );
}

function MeasuredSection({ data }: { data: CostConsole }) {
  const { t, i18n } = useLingui();
  const money = useMoney();
  return (
    <FormSection
      title={t`Measured cost per 1,000 active licenses`}
      description={t`Measured with the simulator on ${formatDate(data.report.generatedAt)} and priced with the assumptions of ${data.report.assumptionsAsOf}. Per month.`}
    >
      <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-[max-content_1fr]">
        {Object.entries(data.report.costPerThousandCents).map(([name, cents]) => (
          <div key={name} className="contents">
            <dt className="text-muted-foreground">{i18n._(labelOf(COST_COMPONENT_LABELS, name))}</dt>
            <dd className="tabular-nums">{money(cents)}</dd>
          </div>
        ))}
        <dt className="font-medium">
          <Trans>Total</Trans>
        </dt>
        <dd className="font-medium tabular-nums">{money(data.report.totalPerThousandCents)}</dd>
        <dt className="text-muted-foreground">
          <Trans>Scales</Trans>
        </dt>
        <dd className="tabular-nums">
          {data.report.scales
            .map((scale) =>
              scale.isMeasured ? formatNumber(scale.licenses) : t`${formatNumber(scale.licenses)} (estimated)`,
            )
            .join(", ")}
        </dd>
        <dt className="text-muted-foreground">
          <Trans>Real, last 30 days</Trans>
        </dt>
        <dd className="tabular-nums">
          {data.real.centsPerThousandPerMonth === null ? (
            <Trans>No daily costs loaded yet</Trans>
          ) : (
            money(data.real.centsPerThousandPerMonth)
          )}
        </dd>
      </dl>
    </FormSection>
  );
}

function SnapshotForm() {
  const { t, i18n } = useLingui();
  const withReauth = useReauth();
  const queryClient = useQueryClient();
  const dayId = useId();
  const componentId = useId();
  const amountId = useId();
  const sourceId = useId();
  const [form, setForm] = useState({ day: "", component: "compute", amount: "", source: "" });
  const cents = parseMoney(form.amount, USD);
  const save = useMutation({
    mutationFn: () =>
      withReauth(() =>
        api("PUT", "/v1/cloud/operator/costs/snapshots", {
          day: form.day,
          entries: [{ component: form.component, amountCents: cents, units: {}, source: form.source.trim() }],
        }),
      ),
    onSuccess: async () => {
      setForm((current) => ({ ...current, amount: "" }));
      await queryClient.invalidateQueries({ queryKey: COST_CONSOLE_KEY });
    },
  });
  return (
    <FormCard
      id="cloud-costs-snapshot"
      label={t`Load the real cost of a day`}
      onSubmit={(event) => {
        event.preventDefault();
        save.mutate();
      }}
      actions={
        <Button
          type="submit"
          disabled={save.isPending || cents === null || form.day === "" || form.source.trim() === ""}
        >
          <Trans>Save cost</Trans>
        </Button>
      }
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={t`Day`} htmlFor={dayId} error={fieldMessageOf(save.error, "day")}>
          <Input
            id={dayId}
            type="date"
            required
            value={form.day}
            onChange={(event) => setForm({ ...form, day: event.target.value })}
          />
        </Field>
        <Field label={t`Component`} htmlFor={componentId} error={fieldMessageOf(save.error, "entries.0.component")}>
          <Select
            id={componentId}
            value={form.component}
            onChange={(event) => setForm({ ...form, component: event.target.value })}
          >
            {COST_COMPONENT_NAMES.map((name) => (
              <option key={name} value={name}>
                {i18n._(labelOf(COST_COMPONENT_LABELS, name))}
              </option>
            ))}
          </Select>
        </Field>
        <Field label={t`Amount in USD`} htmlFor={amountId} error={fieldMessageOf(save.error, "entries.0.amountCents")}>
          <Input
            id={amountId}
            inputMode="decimal"
            required
            autoComplete="off"
            value={form.amount}
            onChange={(event) => setForm({ ...form, amount: event.target.value })}
          />
        </Field>
        <Field label={t`Source`} htmlFor={sourceId} error={fieldMessageOf(save.error, "entries.0.source")}>
          <Input
            id={sourceId}
            required
            maxLength={200}
            autoComplete="off"
            value={form.source}
            onChange={(event) => setForm({ ...form, source: event.target.value })}
          />
        </Field>
      </div>
      <FormError error={save.error} />
    </FormCard>
  );
}

function SnapshotsSection({ data }: { data: CostConsole }) {
  const { t, i18n } = useLingui();
  const money = useMoney();
  return (
    <FormSection
      title={t`Real daily costs`}
      description={t`Loaded by the operator from the invoices of the providers. They feed the real cost per 1,000 active licenses.`}
    >
      <Table label={t`Real daily costs`}>
        <TableHead>
          <tr>
            <Th>
              <Trans>Day</Trans>
            </Th>
            <Th>
              <Trans>Component</Trans>
            </Th>
            <Th align="end">
              <Trans>Amount</Trans>
            </Th>
            <Th>
              <Trans>Source</Trans>
            </Th>
          </tr>
        </TableHead>
        <tbody>
          <TableState
            columns={4}
            isLoading={false}
            error={null}
            isEmpty={data.real.snapshots.length === 0}
            emptyIcon={Calculator}
            emptyTitle={t`No daily costs loaded`}
          />
          {data.real.snapshots.map((row) => (
            <TableRow key={`${row.day}-${row.component}`}>
              <Td>{formatDateTime(`${row.day}T00:00:00Z`, { dateStyle: "medium", timeZone: "UTC" })}</Td>
              <Td>{i18n._(labelOf(COST_COMPONENT_LABELS, row.component))}</Td>
              <Td align="end" className="tabular-nums">
                {money(row.amountCents)}
              </Td>
              <Td className="break-words">{row.source}</Td>
            </TableRow>
          ))}
        </tbody>
      </Table>
    </FormSection>
  );
}

export function Page() {
  const { t } = useLingui();
  const me = useMe();
  const costs = useQuery({ ...costConsoleQuery, enabled: me.user.isInstanceOperator });
  if (!me.user.isInstanceOperator) {
    return (
      <div className="flex flex-col gap-6">
        <title>{t`Costs`}</title>
        <PageHeader
          icon={Calculator}
          title={t`Costs`}
          description={t`Only the operator of the instance opens this page.`}
        />
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-6">
      <title>{t`Costs`}</title>
      <PageHeader
        icon={Calculator}
        title={t`Costs`}
        description={t`What it costs to run 1,000 active licenses and the margin of every plan.`}
      />
      {costs.data ? (
        <>
          <MarginSection data={costs.data} />
          <MeasuredSection data={costs.data} />
          <SnapshotForm />
          <SnapshotsSection data={costs.data} />
        </>
      ) : (
        <LoadingOrError error={costs.error} />
      )}
    </div>
  );
}
