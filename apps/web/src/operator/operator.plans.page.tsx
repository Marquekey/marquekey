import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { addDays } from "@marquekey/platform/time";
import { fieldMessageOf } from "@marquekey/ui/api-error.ts";
import { Badge } from "@marquekey/ui/badge.tsx";
import { Button } from "@marquekey/ui/button.tsx";
import { ConfirmButton, ConfirmDialog } from "@marquekey/ui/confirm-dialog.tsx";
import { Checkbox, Field, FormError, Input, Notice } from "@marquekey/ui/form.tsx";
import { FormCard, FormSection } from "@marquekey/ui/form-section.tsx";
import { formatDate, formatNumber, limitText } from "@marquekey/ui/format.ts";
import { PageHeader } from "@marquekey/ui/page-header.tsx";
import { LoadingOrError } from "@marquekey/ui/page-state.tsx";
import { Select } from "@marquekey/ui/select.tsx";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Layers } from "lucide-react";
import { useId, useState } from "react";
import { api } from "../infra/api.ts";
import type { NavEntry } from "../infra/pages.ts";
import { useReauth } from "../infra/reauth.tsx";
import { useMe } from "../infra/session.ts";
import {
  type CatalogPlan,
  lowersPlan,
  PLAN_CATALOG_KEY,
  type PlanCatalog,
  type PlanVersion,
  type PlanVersionInput,
  planCatalogQuery,
  versionInForce,
} from "./operator.plans.queries.ts";

export const route = "/organization/plans";

export const nav: NavEntry = {
  section: "organization",
  label: msg`Cloud plans`,
  icon: Layers,
  isOperatorOnly: true,
  isCloudOnly: true,
};

const MAXIMA = [
  ["maxActiveLicenses", msg`Active licenses`],
  ["maxProducts", msg`Products`],
  ["maxUsers", msg`Users`],
  ["maxDomains", msg`Custom domains`],
] as const;

const BASE_CAPABILITIES = ["usage.metering", "data.portability"];

const QUOTA_LABELS: Record<string, MessageDescriptor> = {
  "quotas.emailsPerMonth": msg`Emails per month`,
  "quotas.apiRequestsPerMinute": msg`API requests per minute`,
  "quotas.webhookDeliveriesPerMinute": msg`Webhook deliveries per minute`,
  "quotas.instanceRequestsPerMinutePerProduct": msg`New activations per minute and product`,
  "quotas.importRowsPerJob": msg`Rows per import`,
  "events.retentionDays": msg`Days of events kept`,
};

const KIND_LABELS: Record<CatalogPlan["kind"], MessageDescriptor> = {
  standard: msg`Published`,
  custom: msg`Custom`,
  internal: msg`Internal`,
};

const refreshKey = { queryKey: PLAN_CATALOG_KEY };

type Draft = Record<string, string>;

function draftOf(version: PlanVersion, catalog: PlanCatalog): Draft {
  const draft: Draft = {};
  for (const [key] of MAXIMA) {
    draft[key] = String(version[key]);
  }
  for (const key of catalog.quotaKeys) {
    draft[`quota:${key}`] = String(version.quotas[key] ?? "");
  }
  for (const key of catalog.limitKeys) {
    draft[`limit:${key}`] = version.limits[key] === undefined ? "" : String(version.limits[key]);
  }
  return draft;
}

function inputOf(
  draft: Draft,
  catalog: PlanCatalog,
  choices: { capabilities: string[]; poweredBy: boolean; customDomains: boolean },
): PlanVersionInput {
  const number = (key: string) => Number(draft[key] ?? "0");
  const limits: Record<string, number> = {};
  for (const key of catalog.limitKeys) {
    const value = draft[`limit:${key}`]?.trim() ?? "";
    if (value !== "") {
      limits[key] = Number(value);
    }
  }
  return {
    maxActiveLicenses: number("maxActiveLicenses"),
    maxProducts: number("maxProducts"),
    maxUsers: number("maxUsers"),
    maxDomains: number("maxDomains"),
    capabilities: [...new Set([...BASE_CAPABILITIES, ...choices.capabilities])],
    limits,
    quotas: Object.fromEntries(catalog.quotaKeys.map((key) => [key, number(`quota:${key}`)])),
    poweredBy: choices.poweredBy,
    customDomains: choices.customDomains,
  };
}

function NumberField({
  label,
  value,
  placeholder,
  isRequired = true,
  onChange,
}: {
  label: string;
  value: string;
  placeholder?: string;
  isRequired?: boolean;
  onChange: (value: string) => void;
}) {
  const id = useId();
  return (
    <Field label={label} htmlFor={id}>
      <Input
        id={id}
        type="number"
        inputMode="numeric"
        min={0}
        step={1}
        autoComplete="off"
        className="tabular-nums"
        required={isRequired}
        value={value}
        placeholder={placeholder}
        onChange={(event) => onChange(event.target.value)}
      />
    </Field>
  );
}

function VersionForm({ plan, version, catalog }: { plan: CatalogPlan; version: PlanVersion; catalog: PlanCatalog }) {
  const { t, i18n } = useLingui();
  const withReauth = useReauth();
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState(() => draftOf(version, catalog));
  const [capabilities, setCapabilities] = useState(version.capabilities);
  const [poweredBy, setPoweredBy] = useState(version.poweredBy);
  const [customDomains, setCustomDomains] = useState(version.customDomains);
  const [loweringFrom, setLoweringFrom] = useState<string | null>(null);
  const currentInput = () => inputOf(draft, catalog, { capabilities, poweredBy, customDomains });
  const save = useMutation({
    mutationFn: () =>
      withReauth(() => api<CatalogPlan>("POST", `/v1/cloud/operator/plans/${plan.id}/versions`, currentInput())),
    onSuccess: () => queryClient.invalidateQueries(refreshKey),
  });
  const set = (key: string) => (value: string) => setDraft((current) => ({ ...current, [key]: value }));
  const saved = save.data ? versionInForce(save.data) : null;
  const pending = save.data?.versions.find((candidate) => candidate.isPending) ?? null;
  const planName = plan.name;
  return (
    <FormCard
      id={`plan-version-${plan.id}`}
      label={t`New version of ${plan.name}`}
      onSubmit={(event) => {
        event.preventDefault();
        const now = new Date();
        if (lowersPlan(plan, currentInput(), now)) {
          setLoweringFrom(formatDate(addDays(now, catalog.noticeDays)));
          return;
        }
        save.mutate();
      }}
      actions={
        <Button type="submit" isLoading={save.isPending}>
          <Trans>Save new version</Trans>
        </Button>
      }
    >
      <p className="text-muted-foreground text-sm">
        <Trans>
          Raising values applies right away. Lowering anything waits for the notice days and then applies from each
          vendor's next billing period; the owners on this plan are told by email. A version that has not started yet is
          replaced.
        </Trans>
      </p>
      <fieldset className="grid gap-4 sm:grid-cols-4">
        <legend className="mb-2 font-medium text-sm">
          <Trans>Plan limits</Trans>
        </legend>
        {MAXIMA.map(([key, label]) => (
          <NumberField key={key} label={i18n._(label)} value={draft[key] ?? ""} onChange={set(key)} />
        ))}
      </fieldset>
      <fieldset className="grid gap-4 sm:grid-cols-3">
        <legend className="mb-2 font-medium text-sm">
          <Trans>Quotas</Trans>
        </legend>
        {catalog.quotaKeys.map((key) => {
          const label = QUOTA_LABELS[key];
          return (
            <NumberField
              key={key}
              label={label ? i18n._(label) : key}
              value={draft[`quota:${key}`] ?? ""}
              onChange={set(`quota:${key}`)}
            />
          );
        })}
      </fieldset>
      <fieldset className="flex flex-col gap-1">
        <legend className="mb-2 font-medium text-sm">
          <Trans>Capabilities</Trans>
        </legend>
        <div className="grid gap-x-4 sm:grid-cols-3">
          {catalog.capabilities.map((capability) => (
            <Checkbox
              key={capability}
              label={<span translate="no">{capability}</span>}
              checked={BASE_CAPABILITIES.includes(capability) || capabilities.includes(capability)}
              disabled={BASE_CAPABILITIES.includes(capability)}
              onChange={(event) =>
                setCapabilities((current) =>
                  event.target.checked ? [...current, capability] : current.filter((name) => name !== capability),
                )
              }
            />
          ))}
        </div>
      </fieldset>
      <fieldset className="grid gap-4 sm:grid-cols-3">
        <legend className="mb-2 font-medium text-sm">
          <Trans>Limits of capabilities</Trans>
        </legend>
        {catalog.limitKeys.map((key) => (
          <NumberField
            key={key}
            label={key}
            value={draft[`limit:${key}`] ?? ""}
            placeholder={t`Unlimited`}
            isRequired={false}
            onChange={set(`limit:${key}`)}
          />
        ))}
      </fieldset>
      <div className="flex flex-col gap-1">
        <Checkbox
          label={t`Show "Powered by" in the store, the portal and emails`}
          checked={poweredBy}
          onChange={(event) => setPoweredBy(event.target.checked)}
        />
        <Checkbox
          label={t`Custom domains`}
          checked={customDomains}
          onChange={(event) => setCustomDomains(event.target.checked)}
        />
      </div>
      {pending ? (
        <Notice tone="warning">
          <Trans>
            Saved. It applies from the first billing period of each vendor that starts on{" "}
            {formatDate(pending.effectiveFrom)} or later, and the owners were told.
          </Trans>
        </Notice>
      ) : (
        saved && (
          <Notice>
            <Trans>Saved. It already applies to every vendor on this plan.</Trans>
          </Notice>
        )
      )}
      <FormError error={save.error} />
      <ConfirmDialog
        open={loweringFrom !== null}
        onClose={() => setLoweringFrom(null)}
        title={t`Lower ${planName}?`}
        description={t`The owners of every vendor on this plan are told by email now. It applies from the first billing period of each vendor that starts on ${loweringFrom} or later.`}
        confirmLabel={t`Save and tell the owners`}
        onConfirm={() => save.mutate()}
      />
    </FormCard>
  );
}

function VersionSummary({ version }: { version: PlanVersion }) {
  const { i18n } = useLingui();
  return (
    <dl className="grid grid-cols-2 gap-x-6 gap-y-1.5 text-sm sm:grid-cols-4">
      {MAXIMA.map(([key, label]) => (
        <div key={key} className="flex flex-col">
          <dt className="text-muted-foreground">{i18n._(label)}</dt>
          <dd className="font-medium tabular-nums">{formatNumber(version[key])}</dd>
        </div>
      ))}
      {Object.entries(version.limits).map(([key, value]) => (
        <div key={key} className="flex flex-col">
          <dt className="text-muted-foreground" translate="no">
            {key}
          </dt>
          <dd className="font-medium tabular-nums">{limitText(value)}</dd>
        </div>
      ))}
    </dl>
  );
}

function PlanCard({ plan, catalog }: { plan: CatalogPlan; catalog: PlanCatalog }) {
  const { t, i18n } = useLingui();
  const withReauth = useReauth();
  const queryClient = useQueryClient();
  const [isEditing, setIsEditing] = useState(false);
  const current = versionInForce(plan);
  const pending = plan.versions.find((version) => version.isPending) ?? null;
  const archive = useMutation({
    mutationFn: () => withReauth(() => api("POST", `/v1/cloud/operator/plans/${plan.id}/archive`)),
    onSuccess: () => queryClient.invalidateQueries(refreshKey),
  });
  const canArchive = plan.archivedAt === null && plan.kind !== "internal" && plan.planKey !== "dev";
  const isArchived = plan.archivedAt !== null;
  return (
    <article aria-labelledby={`plan-${plan.id}`} className="flex flex-col gap-4 rounded-xl border bg-card p-5 sm:p-6">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1">
          <h3 id={`plan-${plan.id}`} className="flex flex-wrap items-center gap-2 font-semibold">
            <span translate="no">{plan.name}</span>
            <Badge tone={plan.kind === "standard" ? "neutral" : "outline"}>{i18n._(KIND_LABELS[plan.kind])}</Badge>
            {isArchived && (
              <Badge tone="warning" hasGlyph>
                <Trans>Archived</Trans>
              </Badge>
            )}
          </h3>
          <p className="text-muted-foreground text-sm">
            <span translate="no">{plan.planKey}</span>
            {", "}
            <Trans>Vendors on it: {plan.vendors}</Trans>
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {current && !isArchived && (
            <Button
              variant="outline"
              size="sm"
              aria-expanded={isEditing}
              aria-controls={`plan-version-${plan.id}`}
              onClick={() => setIsEditing(!isEditing)}
            >
              {isEditing ? t`Close` : t`New version`}
            </Button>
          )}
          {canArchive && (
            <ConfirmButton
              variant="ghost"
              size="sm"
              title={t`Archive ${plan.name}?`}
              description={t`The vendors on it keep it until they change plan. It is no longer offered nor assignable.`}
              confirmLabel={t`Archive plan`}
              isLoading={archive.isPending}
              onConfirm={() => archive.mutate()}
            >
              <Trans>Archive</Trans>
            </ConfirmButton>
          )}
        </div>
      </header>
      {current ? <VersionSummary version={current} /> : null}
      {pending && (
        <Notice tone="warning">
          <Trans>
            A lower version waits: it applies from the first billing period of each vendor that starts on{" "}
            {formatDate(pending.effectiveFrom)} or later.
          </Trans>
        </Notice>
      )}
      <FormError error={archive.error} />
      {isEditing && current && <VersionForm key={plan.id} plan={plan} version={current} catalog={catalog} />}
    </article>
  );
}

function CustomPlanForm({ catalog }: { catalog: PlanCatalog }) {
  const { t } = useLingui();
  const withReauth = useReauth();
  const queryClient = useQueryClient();
  const copyId = useId();
  const keyId = useId();
  const nameId = useId();
  const sources = catalog.data.filter((plan) => plan.archivedAt === null && versionInForce(plan) !== null);
  const [form, setForm] = useState({ copyFromPlanId: sources[0]?.id ?? "", planKey: "", name: "" });
  const create = useMutation({
    mutationFn: () => withReauth(() => api<CatalogPlan>("POST", "/v1/cloud/operator/plans", form)),
    onSuccess: async () => {
      setForm((current) => ({ ...current, planKey: "", name: "" }));
      await queryClient.invalidateQueries(refreshKey);
    },
  });
  return (
    <FormCard
      id="custom-plan"
      label={t`New custom plan`}
      onSubmit={(event) => {
        event.preventDefault();
        create.mutate();
      }}
      actions={
        <Button type="submit" isLoading={create.isPending} disabled={form.planKey === "" || form.name.trim() === ""}>
          <Trans>Create plan</Trans>
        </Button>
      }
    >
      <div className="grid gap-4 sm:grid-cols-3">
        <Field label={t`Copy the terms of`} htmlFor={copyId} error={fieldMessageOf(create.error, "copyFromPlanId")}>
          <Select
            id={copyId}
            value={form.copyFromPlanId}
            onChange={(event) => setForm({ ...form, copyFromPlanId: event.target.value })}
          >
            {sources.map((plan) => (
              <option key={plan.id} value={plan.id}>
                {plan.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field
          label={t`Key`}
          htmlFor={keyId}
          error={fieldMessageOf(create.error, "planKey")}
          hint={t`Lowercase letters, digits, - and _`}
        >
          <Input
            id={keyId}
            name="planKey"
            autoComplete="off"
            spellCheck={false}
            maxLength={40}
            pattern="[a-z0-9]([a-z0-9_\-]{0,38}[a-z0-9])?"
            placeholder="enterprise-example"
            value={form.planKey}
            onChange={(event) => setForm({ ...form, planKey: event.target.value.toLowerCase() })}
          />
        </Field>
        <Field label={t`Name`} htmlFor={nameId} error={fieldMessageOf(create.error, "name")}>
          <Input
            id={nameId}
            name="name"
            autoComplete="off"
            maxLength={100}
            value={form.name}
            onChange={(event) => setForm({ ...form, name: event.target.value })}
          />
        </Field>
      </div>
      {create.isSuccess && (
        <Notice>
          <Trans>Created. Assign it from the page of the vendor, then adjust its terms with a new version.</Trans>
        </Notice>
      )}
      <FormError error={create.error} />
    </FormCard>
  );
}

export function Page() {
  const { t } = useLingui();
  const me = useMe();
  const catalog = useQuery({ ...planCatalogQuery, enabled: me.user.isInstanceOperator });
  return (
    <div className="flex max-w-4xl flex-col gap-8">
      <title>{t`Cloud plans`}</title>
      <PageHeader
        icon={Layers}
        title={t`Cloud plans`}
        description={t`What each plan of the cloud includes. Vendors who pay keep their price; prices are set in Instance.`}
      />
      {!me.user.isInstanceOperator && (
        <p className="text-muted-foreground text-sm">
          <Trans>Only the operator of the instance opens this page.</Trans>
        </p>
      )}
      {me.user.isInstanceOperator && !catalog.data && <LoadingOrError error={catalog.error} />}
      {catalog.data && (
        <>
          <FormSection
            title={t`Custom plans`}
            description={t`A plan for one customer, copied from another and assigned by you. It is neither public nor self-service.`}
          >
            <CustomPlanForm catalog={catalog.data} />
          </FormSection>
          <FormSection title={t`All plans`}>
            <div className="flex flex-col gap-4">
              {catalog.data.data.map((plan) => (
                <PlanCard key={plan.id} plan={plan} catalog={catalog.data} />
              ))}
            </div>
          </FormSection>
        </>
      )}
    </div>
  );
}
