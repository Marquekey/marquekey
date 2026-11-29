import { Trans, useLingui } from "@lingui/react/macro";
import { fieldMessageOf } from "@marquekey/ui/api-error.ts";
import { Button } from "@marquekey/ui/button.tsx";
import { Checkbox, Field, FormError, Input, Notice, Textarea } from "@marquekey/ui/form.tsx";
import { FormCard, FormSection } from "@marquekey/ui/form-section.tsx";
import { Select } from "@marquekey/ui/select.tsx";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useId, useState } from "react";
import { useCapabilityGate } from "../capabilities/capabilities.gate.tsx";
import { invalidLimitCodes, parseCount, parseLimitValues } from "../infra/amounts.ts";
import { api } from "../infra/api.ts";
import { useAllows, useSubject } from "../infra/can.ts";
import { LinkButton } from "../infra/link-button.tsx";
import { useMode } from "../infra/mode.ts";
import { productsQuery } from "../infra/product.queries.ts";
import { type ResellerCatalog, useProductCatalog } from "../infra/product-catalog.ts";
import { useProductScope, useVendorId } from "../infra/product-scope.ts";
import { slugOf } from "../products/products.labels.ts";
import { type Feature, issuersQuery, trustQuery } from "../products/products.queries.ts";
import { PLANS_KEY, type Plan, planOfflineLifeQuery } from "./plans.queries.ts";
import {
  ActivationsField,
  CeilingSection,
  LicensingModelField,
  LicensingNotices,
  LimitsSection,
  ResellerTopologyField,
  useViolationText,
} from "./plans.sections.tsx";
import {
  buildPlanBody,
  type Ceiling,
  ceilingOfCertificate,
  ceilingViolations,
  daysOf,
  firstViolationKey,
  initialPlanForm,
  type ResellerTopology,
  resellerTopologyOf,
  type SubmittedFields,
  serverFieldErrors,
  unavailableLimitCodes,
  unchangedFieldErrors,
} from "./plans.terms.ts";

type EditableTerm = "fixed" | "perpetual";

function useServerErrors(error: Error | null, submitted: SubmittedFields | undefined, current: SubmittedFields) {
  const violationText = useViolationText();
  const errors = serverFieldErrors(error, violationText);
  return {
    fieldErrors: unchangedFieldErrors(errors, submitted, current),
    formError: firstViolationKey(errors) === null ? error : null,
  };
}

function focusFirstViolation(error: Error) {
  const violationKey = firstViolationKey(serverFieldErrors(error, () => ""));
  if (violationKey) {
    [...document.querySelectorAll<HTMLElement>("[data-violation]")]
      .find((element) => element.dataset.violation === violationKey)
      ?.focus();
  }
}

function useCeiling(productId: string, isVendor: boolean): Ceiling | null {
  const [mode] = useMode();
  const canReadRoot = useAllows("roots.get", productId);
  const canListIssuers = useAllows("issuers.list", productId);
  const enabled = productId !== "" && isVendor && canReadRoot && canListIssuers;
  const trust = useQuery({ ...trustQuery(productId, mode), enabled });
  const issuers = useQuery({ ...issuersQuery(productId, mode), enabled });
  const active = issuers.data?.data.find((issuer) => issuer.kid === trust.data?.activeKid);
  return active?.current ? ceilingOfCertificate(active.current.certificate) : null;
}

function ceilingOfResellerCatalog(catalog: ResellerCatalog): Ceiling {
  return {
    features: catalog.features.map((feature) => feature.code),
    limits: Object.fromEntries(
      catalog.limits.flatMap((limit) => (limit.max === null ? [] : [[limit.code, limit.max] as const])),
    ),
    mdl: 0,
    mac: catalog.maxActivations ?? Number.MAX_SAFE_INTEGER,
    grace: 0,
  };
}

function usePlanCatalog(chosen: string) {
  const vendorId = useVendorId();
  const { isReseller } = useSubject();
  const isVendor = !isReseller;
  const products = useQuery({ ...productsQuery(vendorId), enabled: isVendor });
  const { resale, features, limits } = useProductCatalog(chosen);
  const vendorCeiling = useCeiling(chosen, isVendor);
  if (isReseller) {
    return {
      productId: chosen || (resale?.product.id ?? ""),
      products: resale ? [resale.product] : [],
      features,
      limits,
      ceiling: resale ? ceilingOfResellerCatalog(resale) : null,
    };
  }
  return { productId: chosen, products: products.data ?? [], features, limits, ceiling: vendorCeiling };
}

function DaysField({
  label,
  hint,
  value,
  onChange,
  isOptional,
}: {
  label: string;
  hint?: string;
  value: string;
  onChange: (value: string) => void;
  isOptional?: boolean;
}) {
  const id = useId();
  return (
    <Field label={label} htmlFor={id} hint={hint}>
      <Input
        id={id}
        inputMode="decimal"
        required={!isOptional}
        autoComplete="off"
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
    </Field>
  );
}

function OfflineLifeNotice({ planId }: { planId: string }) {
  const { data } = useQuery(planOfflineLifeQuery(planId));
  if (!data) {
    return null;
  }
  const days = daysOf(data.effectiveSeconds);
  if (data.boundedBy === "certificate") {
    return (
      <Notice tone="warning">
        <Trans>
          Instances without network get {days} days for now: the issuer certificate ends sooner and cannot be renewed
          ahead. Renew it to give the full life.
        </Trans>
      </Notice>
    );
  }
  if (data.boundedBy !== null) {
    return (
      <Notice tone="warning">
        <Trans>Instances without network get {days} days: that is the longest document this issuer can sign.</Trans>
      </Notice>
    );
  }
  return (
    <p className="text-muted-foreground text-sm">
      {data.renewsCertificate ? (
        <Trans>
          Instances without network get {days} days. The issuer certificate is renewed ahead when a document needs it.
        </Trans>
      ) : (
        <Trans>Instances without network get {days} days.</Trans>
      )}
    </p>
  );
}

function OfflineLife({ plan }: { plan: Plan | null }) {
  return plan ? <OfflineLifeNotice planId={plan.id} /> : null;
}

export function licensingModelChange(
  kind: Plan["kind"],
  chosen: Plan["licensingModel"],
  saved: Plan["licensingModel"],
): { licensingModel?: Plan["licensingModel"] } {
  return kind === "reseller" || chosen === saved ? {} : { licensingModel: chosen };
}

function submitPlan(
  plan: Plan | null,
  body: ReturnType<typeof buildPlanBody> & { licensingModel?: Plan["licensingModel"] },
  created: Record<string, unknown>,
) {
  if (plan?.isSystem) {
    const { features: _features, wildcard: _wildcard, limits: _limits, ...own } = body;
    return api<Plan>("PATCH", `/v1/plans/${plan.id}`, own);
  }
  return plan
    ? api<Plan>("PATCH", `/v1/plans/${plan.id}`, body)
    : api<Plan>("POST", "/v1/plans", { ...body, ...created });
}

function FeaturesSection({
  productId,
  isReseller,
  catalog,
  wildcard,
  onWildcard,
  features,
  onToggle,
  errors,
}: {
  productId: string;
  isReseller: boolean;
  catalog: readonly Feature[];
  wildcard: boolean;
  onWildcard: (value: boolean) => void;
  features: readonly string[];
  onToggle: (code: string, checked: boolean) => void;
  errors: Readonly<Record<string, string>>;
}) {
  const { t } = useLingui();
  return (
    <FormSection
      title={t`Features`}
      description={isReseller ? t`What the reseller can sell.` : t`What licenses from this plan switch on.`}
    >
      {productId === "" ? (
        <p className="text-muted-foreground text-sm">
          <Trans>Choose a product to see its features.</Trans>
        </p>
      ) : (
        <>
          <Checkbox
            label={t`All sellable features`}
            checked={wildcard}
            onChange={(e) => onWildcard(e.target.checked)}
          />
          <div className="grid gap-x-4 sm:grid-cols-2">
            {catalog.map((feature) => (
              <div key={feature.id}>
                <Checkbox
                  id={`feature-${feature.id}`}
                  data-violation={`feature:${feature.code}`}
                  aria-invalid={errors[feature.code] !== undefined || undefined}
                  aria-describedby={errors[feature.code] !== undefined ? `feature-${feature.id}-error` : undefined}
                  label={
                    <>
                      <code translate="no" className="font-mono text-xs">
                        {feature.code}
                      </code>
                      {feature.labels.en && <span className="ml-2 text-muted-foreground">{feature.labels.en}</span>}
                    </>
                  }
                  checked={features.includes(feature.code)}
                  onChange={(e) => onToggle(feature.code, e.target.checked)}
                />
                {errors[feature.code] !== undefined && (
                  <p id={`feature-${feature.id}-error`} className="pb-1 pl-6 text-destructive text-xs">
                    {errors[feature.code]}
                  </p>
                )}
              </div>
            ))}
          </div>
          {catalog.length === 0 && (
            <p className="text-muted-foreground text-sm">
              <Trans>This product has no features yet. Add them in its catalog.</Trans>
            </p>
          )}
        </>
      )}
    </FormSection>
  );
}

interface TermSectionProps {
  plan: Plan | null;
  isReseller: boolean;
  ids: { term: string; licensingModel: string; activations: string };
  termDefault: EditableTerm;
  onTermDefault: (term: EditableTerm) => void;
  licensingModel: Plan["licensingModel"];
  onLicensingModel: (model: Plan["licensingModel"]) => void;
  maxActivations: string;
  onMaxActivations: (value: string) => void;
  documentDays: string;
  onDocumentDays: (value: string) => void;
  offlineDays: string;
  onOfflineDays: (value: string) => void;
  graceDays: string;
  onGraceDays: (value: string) => void;
  holdsPlace: boolean;
  onHoldsPlace: (value: boolean) => void;
  activationsError: string | undefined;
}

function TermSection({
  plan,
  isReseller,
  ids,
  termDefault,
  onTermDefault,
  licensingModel,
  onLicensingModel,
  maxActivations,
  onMaxActivations,
  documentDays,
  onDocumentDays,
  offlineDays,
  onOfflineDays,
  graceDays,
  onGraceDays,
  holdsPlace,
  onHoldsPlace,
  activationsError,
}: TermSectionProps) {
  const { t } = useLingui();
  const isFloating = licensingModel === "floating";
  return (
    <FormSection
      title={isReseller ? t`Ceiling of the reseller` : t`Term and activations`}
      description={
        isReseller
          ? t`The most the reseller can give on each license it sells. These values go into its certificate.`
          : t`How long a license from this plan lasts and how many instances it can run.`
      }
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={t`Default term`} htmlFor={ids.term}>
          <Select id={ids.term} value={termDefault} onChange={(e) => onTermDefault(e.target.value as EditableTerm)}>
            <option value="fixed">{t`Fixed term`}</option>
            <option value="perpetual">{t`Perpetual`}</option>
          </Select>
        </Field>
        {!isReseller && (
          <LicensingModelField id={ids.licensingModel} plan={plan} value={licensingModel} onChange={onLicensingModel} />
        )}
        <ActivationsField
          id={ids.activations}
          isFloating={isFloating}
          value={maxActivations}
          onChange={onMaxActivations}
          error={activationsError}
        />
        <DaysField
          label={isReseller ? t`Longest document (days)` : t`Document life (days)`}
          hint={
            isReseller
              ? t`The longest document the reseller can sign.`
              : t`How long an instance keeps working before it must refresh.`
          }
          value={documentDays}
          onChange={onDocumentDays}
        />
        {!isReseller && (
          <DaysField
            label={t`Offline document life (days)`}
            hint={t`Optional. For instances without network.`}
            value={offlineDays}
            onChange={onOfflineDays}
            isOptional
          />
        )}
        {!isFloating && !isReseller && (
          <DaysField
            label={t`Grace (days)`}
            hint={t`Extra time after the document expires.`}
            value={graceDays}
            onChange={onGraceDays}
          />
        )}
      </div>
      {!isReseller && (
        <>
          <LicensingNotices value={licensingModel} plan={plan} />
          <Checkbox
            label={t`A deactivated instance keeps its place until its document expires`}
            checked={holdsPlace}
            onChange={(e) => onHoldsPlace(e.target.checked)}
          />
          <OfflineLife plan={plan} />
        </>
      )}
      {holdsPlace && offlineDays !== "" && Number(offlineDays) >= 30 && (
        <Notice tone="warning">
          <Trans>
            With a long offline document, a deactivated instance can hold its place for that long. You can release it by
            hand from the license.
          </Trans>
        </Notice>
      )}
    </FormSection>
  );
}

function writeOperationOf(plan: Plan | null) {
  return plan ? "plans.update" : "plans.create";
}

export function PlanEditor({ plan }: { plan: Plan | null }) {
  const { t } = useLingui();
  const canManage = useAllows(writeOperationOf(plan), plan?.productId);
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const scopedProduct = useProductScope();
  const ids = {
    name: useId(),
    slug: useId(),
    product: useId(),
    activations: useId(),
    licensingModel: useId(),
    term: useId(),
    metadata: useId(),
    kind: useId(),
  };
  const initial = initialPlanForm(plan);
  const [chosenProduct, setProductId] = useState(plan?.productId ?? scopedProduct ?? "");
  const catalog = usePlanCatalog(chosenProduct);
  const { productId } = catalog;
  const [name, setName] = useState(initial.name);
  const [slug, setSlug] = useState(plan?.slug ?? "");
  const [isSlugEdited, setIsSlugEdited] = useState(false);
  const [sellable, setSellable] = useState(initial.sellable);
  const savedModel = plan?.licensingModel ?? "node_locked";
  const [licensingModel, setLicensingModel] = useState<Plan["licensingModel"]>(savedModel);
  const [maxActivations, setMaxActivations] = useState(initial.maxActivations);
  const [documentDays, setDocumentDays] = useState(initial.documentDays);
  const [offlineDays, setOfflineDays] = useState(initial.offlineDays);
  const [graceDays, setGraceDays] = useState(initial.graceDays);
  const [holdsPlace, setHoldsPlace] = useState(initial.holdsPlace);
  const [termDefault, setTermDefault] = useState<EditableTerm>(initial.termDefault);
  const [wildcard, setWildcard] = useState(initial.wildcard);
  const [features, setFeatures] = useState<string[]>(initial.features);
  const [limitValues, setLimitValues] = useState<Record<string, string>>(initial.limitValues);
  const [metadata, setMetadata] = useState(initial.metadata);
  const [kind, setKind] = useState<Plan["kind"]>(plan?.kind ?? "license");
  const [topology, setTopology] = useState<ResellerTopology>(resellerTopologyOf(plan));
  const isReseller = kind === "reseller";
  const { isReseller: isResellerMember } = useSubject();
  const isResaleLocked = useCapabilityGate("resellers.issuers").isLocked;

  const catalogFeatures = catalog.features.filter((feature) => !feature.archivedAt);
  const limitsCatalog = catalog.limits;
  const catalogLimits = limitsCatalog.items.filter((limit) => !limit.archivedAt);
  const needsCatalog = plan !== null && !plan.isSystem;
  const isCatalogBlocking = needsCatalog && !limitsCatalog.complete;
  const { ceiling } = catalog;

  const enabledCodes = new Set(features);
  if (wildcard) {
    for (const feature of catalogFeatures.filter((item) => item.sellable)) {
      enabledCodes.add(feature.code);
    }
  }
  const unavailableLimits = unavailableLimitCodes(catalogLimits, enabledCodes);
  const parsedLimits = parseLimitValues(limitValues, unavailableLimits);
  const shownLimitValues = Object.fromEntries(
    Object.entries(limitValues).filter(([code]) => catalogLimits.some((limit) => limit.code === code)),
  );
  const hasInvalidLimits = invalidLimitCodes(shownLimitValues, unavailableLimits).length > 0;
  const violations = isReseller
    ? []
    : ceilingViolations(ceiling, {
        features,
        limits: parsedLimits,
        maxActivations: parseCount(maxActivations) ?? 0,
      });

  const save = useMutation({
    mutationFn: (_submitted: SubmittedFields) => {
      const body = buildPlanBody(
        {
          name,
          sellable,
          maxActivations,
          documentDays,
          offlineDays,
          graceDays,
          holdsPlace,
          termDefault,
          features,
          wildcard,
          limits: parsedLimits,
          metadata,
        },
        { activations: t`Activations must be a whole number of at least 1.`, metadata: t`Metadata is not valid JSON.` },
      );
      return submitPlan(
        plan,
        { ...body, ...licensingModelChange(kind, licensingModel, savedModel) },
        {
          ...(isReseller ? { kind, metadata: { reseller: { topology } } } : {}),
          productId,
          slug: isSlugEdited ? slug : slugOf(name),
        },
      );
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: PLANS_KEY });
      await navigate({ to: "/plans" });
    },
    onError: focusFirstViolation,
  });

  const { fieldErrors, formError } = useServerErrors(save.error, save.variables, {
    maxActivations,
    limitValues,
    features,
  });

  const toggleFeature = (code: string, checked: boolean) =>
    setFeatures((current) => (checked ? [...current, code] : current.filter((item) => item !== code)));

  return (
    <FormCard
      id="plan-editor"
      label={plan ? t`Edit plan` : t`New plan`}
      onSubmit={(event) => {
        event.preventDefault();
        save.mutate({ maxActivations, limitValues, features });
      }}
      actions={
        <>
          <LinkButton to="/plans" variant="outline">
            <Trans>Cancel</Trans>
          </LinkButton>
          {canManage && (
            <Button
              type="submit"
              isLoading={save.isPending}
              disabled={productId === "" || isCatalogBlocking || hasInvalidLimits}
            >
              {plan ? <Trans>Save plan</Trans> : <Trans>Create plan</Trans>}
            </Button>
          )}
        </>
      }
    >
      <fieldset disabled={!canManage} className="m-0 flex min-w-0 flex-col gap-5 border-0 p-0">
        <FormSection title={t`Basics`}>
          <div className="grid gap-4 sm:grid-cols-2">
            {!plan && (
              <Field label={t`Product`} htmlFor={ids.product}>
                <Select
                  id={ids.product}
                  required
                  value={productId}
                  onChange={(e) => {
                    setProductId(e.target.value);
                    setFeatures([]);
                    setLimitValues({});
                  }}
                >
                  <option value="">{t`Choose a product`}</option>
                  {catalog.products.map((product) => (
                    <option key={product.id} value={product.id}>
                      {product.name}
                    </option>
                  ))}
                </Select>
              </Field>
            )}
            <Field label={t`Name`} htmlFor={ids.name} error={fieldMessageOf(formError, "name")}>
              <Input
                id={ids.name}
                required
                maxLength={120}
                autoComplete="off"
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </Field>
            {!plan && (
              <Field
                label={t`Slug`}
                htmlFor={ids.slug}
                error={fieldMessageOf(formError, "slug")}
                hint={t`Fixed after creation.`}
              >
                <Input
                  id={ids.slug}
                  required
                  minLength={2}
                  maxLength={40}
                  pattern="[a-z0-9]+(-[a-z0-9]+)*"
                  autoComplete="off"
                  spellCheck={false}
                  value={isSlugEdited ? slug : slugOf(name)}
                  onChange={(e) => {
                    setSlug(e.target.value);
                    setIsSlugEdited(true);
                  }}
                />
              </Field>
            )}
          </div>
          {!plan && !isResellerMember && (
            <Field
              label={t`What this plan sells`}
              htmlFor={ids.kind}
              hint={isResaleLocked ? t`Reseller plans are not included in your Marquekey license.` : undefined}
            >
              <Select id={ids.kind} value={kind} onChange={(e) => setKind(e.target.value as Plan["kind"])}>
                <option value="license">{t`A license`}</option>
                <option value="reseller" disabled={isResaleLocked}>
                  {t`The right to resell this product`}
                </option>
              </Select>
            </Field>
          )}
          {isReseller && <ResellerTopologyField value={topology} isFixed={plan !== null} onChange={setTopology} />}
          <Checkbox
            label={t`Customers can buy this plan in the store`}
            checked={sellable}
            onChange={(e) => setSellable(e.target.checked)}
          />
        </FormSection>

        <TermSection
          plan={plan}
          isReseller={isReseller}
          ids={ids}
          termDefault={termDefault}
          onTermDefault={setTermDefault}
          licensingModel={licensingModel}
          onLicensingModel={setLicensingModel}
          maxActivations={maxActivations}
          onMaxActivations={setMaxActivations}
          documentDays={documentDays}
          onDocumentDays={setDocumentDays}
          offlineDays={offlineDays}
          onOfflineDays={setOfflineDays}
          graceDays={graceDays}
          onGraceDays={setGraceDays}
          holdsPlace={holdsPlace}
          onHoldsPlace={setHoldsPlace}
          activationsError={fieldErrors.activations}
        />

        {plan?.isSystem ? (
          <Notice tone="info">
            <Trans>
              The custom plan has no features or limits of its own. Each license gets them as overrides when you issue
              it.
            </Trans>
          </Notice>
        ) : (
          <>
            <FeaturesSection
              productId={productId}
              isReseller={isReseller}
              catalog={catalogFeatures}
              wildcard={wildcard}
              onWildcard={setWildcard}
              features={features}
              onToggle={toggleFeature}
              errors={fieldErrors.features}
            />

            <LimitsSection
              catalog={catalogLimits}
              values={limitValues}
              onChange={(update) => setLimitValues(update)}
              enabledCodes={enabledCodes}
              errors={fieldErrors.limits}
            />
          </>
        )}

        {!isReseller && (
          <FormSection title={t`Metadata`} description={t`Optional JSON your app reads from the license document.`}>
            <Textarea
              id={ids.metadata}
              isCode
              rows={5}
              spellCheck={false}
              aria-label={t`Metadata (JSON)`}
              value={metadata}
              onChange={(e) => setMetadata(e.target.value)}
            />
          </FormSection>
        )}

        {ceiling && <CeilingSection ceiling={ceiling} violations={violations} />}

        {isCatalogBlocking && limitsCatalog.isError && (
          <Notice tone="warning">
            <Trans>The limits catalog could not be loaded. Reload the page before saving this plan.</Trans>
          </Notice>
        )}
        <FormError error={formError} />
      </fieldset>
    </FormCard>
  );
}
