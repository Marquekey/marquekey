import { Trans, useLingui } from "@lingui/react/macro";
import { fieldMessageOf } from "@marquekey/ui/api-error.ts";
import { Badge } from "@marquekey/ui/badge.tsx";
import { Button } from "@marquekey/ui/button.tsx";
import { ChoiceCard } from "@marquekey/ui/choice-card.tsx";
import { Checkbox, Field, FormError, Input, Notice, Textarea } from "@marquekey/ui/form.tsx";
import { ListCard } from "@marquekey/ui/list-card.tsx";
import { LoadingOrError } from "@marquekey/ui/page-state.tsx";
import { useQuery } from "@tanstack/react-query";
import { type ReactNode, useId, useState } from "react";
import { CountField, MoneyField } from "../infra/amount-fields.tsx";
import { parseCount, parseLimitValues } from "../infra/amounts.ts";
import { useCanOn } from "../infra/can.ts";
import { LinkButton } from "../infra/link-button.tsx";
import { useAllItems } from "../infra/paged.ts";
import { slugOf, useSaleModeLabels } from "../products/products.labels.ts";
import type { SaleMode } from "../products/products.queries.ts";
import { useSalesLabels } from "../sales/sales.labels.ts";
import { SALE_MODES, storeSettingsQuery } from "../sales/sales.queries.ts";
import { connectionsQuery } from "../stripe/stripe.queries.ts";
import { isDraftInvalid, parseItems, parseLimits, toMinorUnits, toSeconds } from "./onboarding.model.ts";
import {
  type CatalogTemplate,
  type OnboardingProgress,
  pick,
  productCatalogQuery,
  templatesQuery,
} from "./onboarding.queries.ts";

export interface StepProps {
  progress: OnboardingProgress;
  isPending: boolean;
  error: unknown;
  save: (input: Record<string, unknown>) => void;
  skip: () => void;
}

function Actions({
  isPending,
  skip,
  submitLabel,
  canSkip = true,
  isDisabled = false,
}: {
  isPending: boolean;
  skip: () => void;
  submitLabel: string;
  canSkip?: boolean;
  isDisabled?: boolean;
}) {
  return (
    <div className="flex flex-wrap justify-end gap-2">
      {canSkip && (
        <Button type="button" variant="ghost" disabled={isPending} onClick={skip}>
          <Trans>Skip and use the default</Trans>
        </Button>
      )}
      <Button type="submit" isLoading={isPending} disabled={isDisabled}>
        {submitLabel}
      </Button>
    </div>
  );
}

type SharedPermission = "products:manage" | "catalog:manage" | "store:manage";

interface SharedStepLock {
  isLocked: boolean;
  notice: ReactNode;
}

function useSharedStepLock(progress: OnboardingProgress, permission: SharedPermission): SharedStepLock {
  const canOn = useCanOn();
  const { product } = progress;
  if (!product || canOn(permission, product.id, "write", product.wentLiveAt ? "live" : "mode")) {
    return { isLocked: false, notice: null };
  }
  return {
    isLocked: true,
    notice: (
      <Notice tone="info">
        {product.wentLiveAt ? (
          <Trans>
            This product is live, so this step also changes what customers see. Saving it needs a role that can change
            it in live and a second factor. You can skip it.
          </Trans>
        ) : (
          <Trans>Your role cannot change this part of the product. You can skip this step.</Trans>
        )}
      </Notice>
    ),
  };
}

function StepForm({ onSubmit, children }: { onSubmit: () => void; children: ReactNode }) {
  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit();
      }}
    >
      {children}
    </form>
  );
}

export function ProductStep({ progress, isPending, error, save, skip }: StepProps) {
  const { t } = useLingui();
  const ids = { name: useId(), slug: useId() };
  const existing = progress.product;
  const [name, setName] = useState(existing?.name ?? "");
  const [slug, setSlug] = useState(existing?.slug ?? "");
  const [isSlugEdited, setIsSlugEdited] = useState(false);
  const typedSlug = isSlugEdited ? slug : slugOf(name);
  const shownSlug = existing ? existing.slug : typedSlug;
  const lock = useSharedStepLock(progress, "products:manage");
  return (
    <ListCard
      title={t`Name your product`}
      description={t`A product is the software you license. It gets its own keys, test and live modes.`}
    >
      <StepForm onSubmit={() => save({ name, slug: shownSlug })}>
        <Field label={t`Name`} htmlFor={ids.name} error={fieldMessageOf(error, "name")}>
          <Input
            id={ids.name}
            required
            maxLength={100}
            autoComplete="off"
            placeholder={t`My product`}
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </Field>
        <Field
          label={t`Slug`}
          htmlFor={ids.slug}
          error={fieldMessageOf(error, "slug")}
          hint={t`Lowercase letters, numbers and hyphens. It appears in license documents and cannot change later.`}
        >
          <Input
            id={ids.slug}
            required
            minLength={2}
            maxLength={40}
            pattern="[a-z0-9]+(-[a-z0-9]+)*"
            autoComplete="off"
            spellCheck={false}
            disabled={existing !== null}
            value={shownSlug}
            onChange={(event) => {
              setSlug(event.target.value);
              setIsSlugEdited(true);
            }}
          />
        </Field>
        {lock.notice}
        <FormError error={error} />
        <Actions
          isPending={isPending}
          skip={skip}
          submitLabel={existing ? t`Save and continue` : t`Create product`}
          isDisabled={lock.isLocked}
        />
      </StepForm>
    </ListCard>
  );
}

function TemplateChoices({
  templates,
  selected,
  onSelect,
}: {
  templates: CatalogTemplate[];
  selected: string | null;
  onSelect: (id: string) => void;
}) {
  const { t, i18n } = useLingui();
  return (
    <fieldset className="m-0 grid gap-3 border-0 p-0 sm:grid-cols-2">
      <legend className="sr-only">{t`Template`}</legend>
      {templates.map((template) => (
        <ChoiceCard
          key={template.id}
          selected={selected === template.id}
          onSelect={() => onSelect(template.id)}
          title={pick(template.names, i18n.locale, template.id)}
          description={pick(template.descriptions, i18n.locale, "")}
        />
      ))}
    </fieldset>
  );
}

export function CatalogStep({ progress, isPending, error, save, skip }: StepProps) {
  const { t } = useLingui();
  const ids = { features: useId(), limits: useId() };
  const templates = useQuery(templatesQuery);
  const [template, setTemplate] = useState<string | null>(progress.template);
  const [features, setFeatures] = useState("");
  const [limits, setLimits] = useState("");
  const lock = useSharedStepLock(progress, "catalog:manage");
  if (!templates.data) {
    return <LoadingOrError error={templates.error} />;
  }
  const extraFeatures = parseItems(features);
  const extraLimits = parseLimits(limits);
  const canSave = template !== null || extraFeatures.length > 0 || extraLimits.length > 0;
  return (
    <ListCard
      title={t`What do you license?`}
      description={t`Start from a template or add your own features and limits. Adding never removes what the product already has.`}
    >
      <StepForm
        onSubmit={() =>
          save({
            ...(template ? { template } : {}),
            ...(extraFeatures.length > 0 ? { features: extraFeatures } : {}),
            ...(extraLimits.length > 0 ? { limits: extraLimits } : {}),
          })
        }
      >
        <TemplateChoices templates={templates.data.templates} selected={template} onSelect={setTemplate} />
        <Field
          label={t`More features`}
          htmlFor={ids.features}
          error={fieldMessageOf(error, "features")}
          hint={t`One per line: an id and an optional label, like sso, Single sign-on.`}
        >
          <Textarea
            id={ids.features}
            rows={3}
            spellCheck={false}
            value={features}
            onChange={(event) => setFeatures(event.target.value)}
          />
        </Field>
        <Field
          label={t`More limits`}
          htmlFor={ids.limits}
          error={fieldMessageOf(error, "limits")}
          hint={t`One per line: an id, a unit and an optional label, like seats, users, Seats.`}
        >
          <Textarea
            id={ids.limits}
            rows={3}
            spellCheck={false}
            value={limits}
            onChange={(event) => setLimits(event.target.value)}
          />
        </Field>
        {lock.notice}
        <FormError error={error} />
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" variant="ghost" disabled={isPending} onClick={skip}>
            <Trans>Skip and use the default</Trans>
          </Button>
          <Button type="submit" isLoading={isPending} disabled={!canSave || lock.isLocked}>
            <Trans>Save and continue</Trans>
          </Button>
        </div>
      </StepForm>
    </ListCard>
  );
}

interface PlanDraft {
  key: number;
  name: string;
  features: string[];
  limits: Record<string, string>;
  maxActivations: string;
  price: string;
  documentDays: string;
  graceDays: string;
}

const MAX_DRAFTS = 5;

function PlanCard({
  draft,
  catalog,
  currency,
  onChange,
  onRemove,
}: {
  draft: PlanDraft;
  catalog: {
    features: { code: string; label: string }[];
    limits: { code: string; unit: string | null; label: string }[];
  };
  currency: string;
  onChange: (next: PlanDraft) => void;
  onRemove: (() => void) | null;
}) {
  const { t } = useLingui();
  const prefix = useId();
  return (
    <div className="flex flex-col gap-4 rounded-lg border p-4">
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={t`Plan name`} htmlFor={`${prefix}-name`}>
          <Input
            id={`${prefix}-name`}
            required
            maxLength={120}
            autoComplete="off"
            value={draft.name}
            onChange={(event) => onChange({ ...draft, name: event.target.value })}
          />
        </Field>
        <MoneyField
          id={`${prefix}-price`}
          label={t`Monthly price (${currency.toUpperCase()})`}
          hint={t`Optional. Without a price the plan is not sold in the store.`}
          currency={currency}
          value={draft.price}
          onChange={(price) => onChange({ ...draft, price })}
        />
      </div>
      {catalog.features.length > 0 && (
        <fieldset className="m-0 flex flex-col gap-1 border-0 p-0">
          <legend className="mb-1 font-medium text-sm">
            <Trans>Features</Trans>
          </legend>
          <div className="grid gap-x-4 sm:grid-cols-2">
            {catalog.features.map((feature) => (
              <Checkbox
                key={feature.code}
                label={feature.label}
                checked={draft.features.includes(feature.code)}
                onChange={(event) =>
                  onChange({
                    ...draft,
                    features: event.target.checked
                      ? [...draft.features, feature.code]
                      : draft.features.filter((code) => code !== feature.code),
                  })
                }
              />
            ))}
          </div>
        </fieldset>
      )}
      {catalog.limits.length > 0 && (
        <div className="grid gap-4 sm:grid-cols-2">
          {catalog.limits.map((limit) => (
            <CountField
              key={limit.code}
              id={`${prefix}-limit-${limit.code}`}
              label={limit.unit ? `${limit.label} (${limit.unit})` : limit.label}
              value={draft.limits[limit.code] ?? ""}
              onChange={(value) => onChange({ ...draft, limits: { ...draft.limits, [limit.code]: value } })}
            />
          ))}
        </div>
      )}
      <details className="text-sm">
        <summary className="cursor-pointer rounded font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring">
          <Trans>Activations, validity and grace</Trans>
        </summary>
        <div className="mt-3 grid gap-4 sm:grid-cols-3">
          <CountField
            id={`${prefix}-act`}
            label={t`Activations`}
            value={draft.maxActivations}
            onChange={(maxActivations) => onChange({ ...draft, maxActivations })}
          />
          <CountField
            id={`${prefix}-doc`}
            label={t`Document validity (days)`}
            value={draft.documentDays}
            onChange={(documentDays) => onChange({ ...draft, documentDays })}
          />
          <CountField
            id={`${prefix}-grace`}
            label={t`Grace (days)`}
            value={draft.graceDays}
            onChange={(graceDays) => onChange({ ...draft, graceDays })}
          />
        </div>
        <p className="mt-2 text-muted-foreground text-xs">
          <Trans>Leave them empty to use the instance defaults.</Trans>
        </p>
      </details>
      {onRemove && (
        <Button type="button" variant="ghost" size="sm" className="self-start" onClick={onRemove}>
          <Trans>Remove this plan</Trans>
        </Button>
      )}
    </div>
  );
}

function PlansForm({
  productId,
  template,
  catalog,
  isPending,
  error,
  save,
  skip,
}: StepProps & {
  productId: string;
  template: CatalogTemplate | undefined;
  catalog: {
    features: { code: string; label: string }[];
    limits: { code: string; unit: string | null; label: string }[];
  };
}) {
  const { t, i18n } = useLingui();
  const currency = useQuery(storeSettingsQuery(productId)).data?.currency ?? "usd";
  const [drafts, setDrafts] = useState<PlanDraft[]>(() => {
    const suggested = template?.suggestedPlan;
    return [
      {
        key: 0,
        name: suggested ? pick(suggested.names, i18n.locale, "Pro") : "Pro",
        features: suggested?.features ?? catalog.features.map((feature) => feature.code),
        limits: Object.fromEntries(
          Object.entries(suggested?.limits ?? {}).map(([code, value]) => [code, String(value)]),
        ),
        maxActivations: "",
        price: "",
        documentDays: "",
        graceDays: "",
      },
    ];
  });
  const [counter, setCounter] = useState(1);
  const slugs = drafts.map((draft, index) => slugOf(draft.name) || `plan-${index + 1}`);
  const hasDuplicates = new Set(slugs).size !== slugs.length;
  const submit = () => {
    if (hasDuplicates) {
      return;
    }
    save({
      plans: drafts.map((draft, index) => {
        const limits = parseLimitValues(draft.limits);
        const activations = parseCount(draft.maxActivations) ?? 0;
        const price = toMinorUnits(draft.price, currency);
        const documentSeconds = toSeconds(draft.documentDays);
        const graceSeconds = toSeconds(draft.graceDays);
        return {
          slug: slugs[index],
          name: draft.name,
          features: draft.features,
          limits,
          ...(Number.isInteger(activations) && activations > 0 ? { maxActivations: activations } : {}),
          ...(price === undefined ? {} : { monthlyAmount: price }),
          ...(documentSeconds ? { documentSeconds } : {}),
          ...(graceSeconds === undefined ? {} : { graceSeconds }),
        };
      }),
    });
  };
  const isInvalid = drafts.some((draft) => isDraftInvalid(draft, currency));
  return (
    <ListCard
      title={t`Make your plans`}
      description={t`A plan is what a license grants: features, limits and how many machines can use it.`}
    >
      <StepForm onSubmit={submit}>
        {drafts.map((draft) => (
          <PlanCard
            key={draft.key}
            draft={draft}
            catalog={catalog}
            currency={currency}
            onChange={(changed) => setDrafts(drafts.map((entry) => (entry.key === draft.key ? changed : entry)))}
            onRemove={drafts.length > 1 ? () => setDrafts(drafts.filter((entry) => entry.key !== draft.key)) : null}
          />
        ))}
        {drafts.length < MAX_DRAFTS && (
          <Button
            type="button"
            variant="outline"
            className="self-start"
            onClick={() => {
              setDrafts([
                ...drafts,
                {
                  key: counter,
                  name: "",
                  features: [],
                  limits: {},
                  maxActivations: "",
                  price: "",
                  documentDays: "",
                  graceDays: "",
                },
              ]);
              setCounter(counter + 1);
            }}
          >
            <Trans>Add another plan</Trans>
          </Button>
        )}
        {hasDuplicates && (
          <p role="alert" className="text-destructive text-sm">
            <Trans>Two plans would get the same id. Give them different names.</Trans>
          </p>
        )}
        <FormError error={error} />
        <Actions
          isPending={isPending}
          skip={skip}
          submitLabel={t`Save and continue`}
          isDisabled={isInvalid || hasDuplicates}
        />
      </StepForm>
    </ListCard>
  );
}

export function PlansStep(props: StepProps) {
  const { i18n } = useLingui();
  const productId = props.progress.product?.id ?? "";
  const catalog = useQuery(productCatalogQuery(productId));
  const templates = useQuery(templatesQuery);
  if (!catalog.data || !templates.data) {
    return <LoadingOrError error={catalog.error ?? templates.error} />;
  }
  const labelOf = (labels: Record<string, string | undefined>, code: string) => pick(labels, i18n.locale, code);
  return (
    <PlansForm
      {...props}
      productId={productId}
      template={templates.data.templates.find((template) => template.id === props.progress.template)}
      catalog={{
        features: catalog.data.features
          .filter((feature) => !feature.archived)
          .map((feature) => ({ code: feature.code, label: labelOf(feature.labels, feature.code) })),
        limits: catalog.data.limits
          .filter((limit) => !limit.archived)
          .map((limit) => ({ code: limit.code, unit: limit.unit, label: labelOf(limit.labels, limit.code) })),
      }}
    />
  );
}

export function SalesStep({ progress, isPending, error, save, skip }: StepProps) {
  const { t } = useLingui();
  const labels = useSalesLabels();
  const [saleMode, setSaleMode] = useState<SaleMode>(progress.product?.saleMode ?? "sales_led");
  const lock = useSharedStepLock(progress, "store:manage");
  return (
    <ListCard
      title={t`How do you sell?`}
      description={t`This sets the store switches to a sensible start. You can change each one later in Sales mode.`}
    >
      <StepForm onSubmit={() => save({ saleMode })}>
        <fieldset className="m-0 grid gap-3 border-0 p-0 sm:grid-cols-3">
          <legend className="sr-only">{t`Sale mode`}</legend>
          {SALE_MODES.map((key) => (
            <ChoiceCard
              key={key}
              selected={saleMode === key}
              onSelect={() => setSaleMode(key)}
              title={labels.mode[key].title}
              description={labels.mode[key].text}
            />
          ))}
        </fieldset>
        {lock.notice}
        <FormError error={error} />
        <Actions isPending={isPending} skip={skip} submitLabel={t`Save and continue`} isDisabled={lock.isLocked} />
      </StepForm>
    </ListCard>
  );
}

export function PaymentsStep({
  progress,
  isPending,
  error,
  save,
  skip,
  skippedSwitches,
}: StepProps & { skippedSwitches: number }) {
  const { t } = useLingui();
  const saleLabels = useSaleModeLabels();
  const connected = useAllItems(connectionsQuery("test")).items.some((entry) => entry.status === "active");
  return (
    <ListCard
      title={t`Get paid`}
      description={t`Connect Stripe to take payments. You can do it later; only the checkout needs it.`}
    >
      <StepForm onSubmit={() => save({})}>
        <div className="flex flex-wrap items-center gap-3 rounded-lg border px-3 py-3 text-sm">
          <span className="min-w-0 flex-1">{progress.product ? saleLabels[progress.product.saleMode] : null}</span>
          {connected ? (
            <Badge tone="success" hasGlyph>
              <Trans>Stripe connected in test mode</Trans>
            </Badge>
          ) : (
            <LinkButton to="/sales/stripe" variant="outline" size="sm">
              <Trans>Connect Stripe</Trans>
            </LinkButton>
          )}
        </div>
        {skippedSwitches > 0 && !connected && (
          <Notice tone="info">
            <Trans>Some store switches stay off until Stripe is connected. Turn them on later in Sales mode.</Trans>
          </Notice>
        )}
        <FormError error={error} />
        <Actions isPending={isPending} skip={skip} submitLabel={t`Finish setup`} />
      </StepForm>
    </ListCard>
  );
}
