import { Trans, useLingui } from "@lingui/react/macro";
import { fieldMessageOf } from "@marquekey/ui/api-error.ts";
import { Button } from "@marquekey/ui/button.tsx";
import { Dialog } from "@marquekey/ui/dialog.tsx";
import { Checkbox, Field, FormError, Input } from "@marquekey/ui/form.tsx";
import { Select } from "@marquekey/ui/select.tsx";
import { useSingleFlight } from "@marquekey/ui/single-flight.ts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
import { activeCustomersQuery, customerQuery } from "../customers/customers.queries.ts";
import { CountField } from "../infra/amount-fields.tsx";
import { isCountInvalid, optionalCount, parseLimitValues } from "../infra/amounts.ts";
import { api } from "../infra/api.ts";
import { useCan } from "../infra/can.ts";
import { LinkButton } from "../infra/link-button.tsx";
import { useProductCatalog } from "../infra/product-catalog.ts";
import { SearchSelect } from "../infra/search-select.tsx";
import { SecretShownOnce } from "../infra/secret-shown-once.tsx";
import { useNames } from "./licenses.names.tsx";
import { LICENSES_KEY, type LicenseKeySecret } from "./licenses.queries.ts";

export function CreateLicenseDialog({
  open,
  onClose,
  productId,
  presetCustomerId,
}: {
  open: boolean;
  onClose: () => void;
  productId: string | null;
  presetCustomerId?: string;
}) {
  const { t } = useLingui();
  const canManage = useCan("licenses:manage");
  const queryClient = useQueryClient();
  const names = useNames();
  const ids = { plan: useId(), customer: useId(), term: useId(), ends: useId() };
  const [planId, setPlanId] = useState("");
  const [customerId, setCustomerId] = useState(presetCustomerId ?? "");
  const [term, setTerm] = useState<"" | "fixed" | "perpetual">("");
  const [endsOn, setEndsOn] = useState("");
  const [sendKey, setSendKey] = useState(false);
  const preset = useQuery({ ...customerQuery(customerId), enabled: customerId !== "" });
  const plans = names.plans.filter((plan) => !plan.archivedAt && (productId === null || plan.productId === productId));
  const plan = plans.find((item) => item.id === planId);
  const isCustom = plan?.isSystem === true;
  const [features, setFeatures] = useState<string[]>([]);
  const [limitValues, setLimitValues] = useState<Record<string, string>>({});
  const [maxActivations, setMaxActivations] = useState("");
  const effectiveTerm = term || (plan?.termDefault === "perpetual" ? "perpetual" : "fixed");
  const isInvalid = isCustom && (Object.values(limitValues).some(isCountInvalid) || isCountInvalid(maxActivations));
  const create = useMutation({
    gcTime: 0,
    mutationFn: () =>
      api<LicenseKeySecret>("POST", "/v1/licenses", {
        planId,
        customerId,
        term: effectiveTerm,
        ...(effectiveTerm === "fixed" && endsOn
          ? { contractEndsAt: new Date(`${endsOn}T23:59:59Z`).toISOString() }
          : {}),
        sendKey,
        ...(isCustom
          ? {
              overrides: {
                featuresAdd: features,
                limits: parseLimitValues(limitValues),
                maxActivations: optionalCount(maxActivations),
              },
            }
          : {}),
      }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: LICENSES_KEY }),
  });
  const once = useSingleFlight();
  const close = () => {
    setPlanId("");
    setTerm("");
    setEndsOn("");
    setSendKey(false);
    setFeatures([]);
    setLimitValues({});
    setMaxActivations("");
    create.reset();
    onClose();
  };
  return (
    <Dialog
      open={open}
      onClose={close}
      title={t`Issue a license`}
      description={t`Pick the plan and the customer. You get the license key once.`}
    >
      {create.data ? (
        <div className="flex flex-col gap-4">
          <SecretShownOnce label={t`License key`} value={create.data.licenseKey} />
          <div className="flex justify-end gap-2">
            <LinkButton to={`/licenses/${create.data.license.id}`} variant="outline">
              <Trans>Open license</Trans>
            </LinkButton>
            <Button onClick={close}>
              <Trans>Done</Trans>
            </Button>
          </div>
        </div>
      ) : (
        <form
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            once(() => create.mutateAsync());
          }}
        >
          <Field label={t`Plan`} htmlFor={ids.plan} error={fieldMessageOf(create.error, "planId")}>
            <Select id={ids.plan} required isSearchable value={planId} onChange={(e) => setPlanId(e.target.value)}>
              <option value="">{t`Choose a plan`}</option>
              {plans.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.isSystem ? t`Custom` : item.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label={t`Customer`} htmlFor={ids.customer} error={fieldMessageOf(create.error, "customerId")}>
            <SearchSelect
              id={ids.customer}
              isRequired
              query={activeCustomersQuery}
              value={customerId}
              selectedLabel={preset.data?.name}
              onChange={setCustomerId}
              optionLabel={(customer) => customer.name}
              placeholder={t`Choose a customer`}
              searchLabel={t`Search customers`}
            />
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={t`Term`} htmlFor={ids.term} error={fieldMessageOf(create.error, "term")}>
              <Select
                id={ids.term}
                value={effectiveTerm}
                onChange={(e) => setTerm(e.target.value as "fixed" | "perpetual")}
              >
                <option value="fixed">{t`Fixed term`}</option>
                <option value="perpetual">{t`Perpetual`}</option>
              </Select>
            </Field>
            {effectiveTerm === "fixed" && (
              <Field label={t`Ends on`} htmlFor={ids.ends} error={fieldMessageOf(create.error, "contractEndsAt")}>
                <Input id={ids.ends} type="date" required value={endsOn} onChange={(e) => setEndsOn(e.target.value)} />
              </Field>
            )}
          </div>
          {plan?.isSystem && (
            <CustomTerms
              productId={plan.productId}
              features={features}
              onFeatures={setFeatures}
              limitValues={limitValues}
              onLimitValues={setLimitValues}
              maxActivations={maxActivations}
              onMaxActivations={setMaxActivations}
            />
          )}
          <Checkbox
            label={t`Email the key to the customer contacts`}
            checked={sendKey}
            onChange={(e) => setSendKey(e.target.checked)}
          />
          <FormError error={create.error} />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={close}>
              <Trans>Cancel</Trans>
            </Button>
            <Button type="submit" disabled={!canManage || isInvalid} isLoading={create.isPending}>
              <Trans>Issue license</Trans>
            </Button>
          </div>
        </form>
      )}
    </Dialog>
  );
}

function CustomTerms({
  productId,
  features,
  onFeatures,
  limitValues,
  onLimitValues,
  maxActivations,
  onMaxActivations,
}: {
  productId: string;
  features: string[];
  onFeatures: (features: string[]) => void;
  limitValues: Record<string, string>;
  onLimitValues: (values: Record<string, string>) => void;
  maxActivations: string;
  onMaxActivations: (value: string) => void;
}) {
  const { t } = useLingui();
  const activationsId = useId();
  const catalog = useProductCatalog(productId);
  const catalogFeatures = catalog.features.filter((feature) => !feature.archivedAt);
  const catalogLimits = catalog.limits.items.filter((limit) => !limit.archivedAt);
  return (
    <div className="flex flex-col gap-4 rounded-md border p-3">
      <p className="text-muted-foreground text-sm">
        <Trans>The custom plan has nothing of its own. Pick what this license gets.</Trans>
      </p>
      <CountField
        id={activationsId}
        label={t`Activations`}
        hint={t`Empty uses the plan default.`}
        value={maxActivations}
        onChange={onMaxActivations}
      />
      {catalogFeatures.length > 0 && (
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1 font-medium text-sm">
            <Trans>Features</Trans>
          </legend>
          {catalogFeatures.map((feature) => (
            <Checkbox
              key={feature.id}
              label={feature.code}
              checked={features.includes(feature.code)}
              onChange={(e) =>
                onFeatures(
                  e.target.checked ? [...features, feature.code] : features.filter((code) => code !== feature.code),
                )
              }
            />
          ))}
        </fieldset>
      )}
      {catalogLimits.length > 0 && (
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1 font-medium text-sm">
            <Trans>Limits</Trans>
          </legend>
          {catalogLimits.map((limit) => {
            const inputId = `custom-limit-${limit.id}`;
            return (
              <div key={limit.id} className="flex flex-wrap items-center justify-between gap-2">
                <label htmlFor={inputId}>
                  <code translate="no" className="font-mono text-xs">
                    {limit.code}
                  </code>
                </label>
                <Input
                  id={inputId}
                  className="w-32"
                  inputMode="numeric"
                  autoComplete="off"
                  placeholder={t`Unlimited`}
                  aria-invalid={isCountInvalid(limitValues[limit.code] ?? "") || undefined}
                  value={limitValues[limit.code] ?? ""}
                  onChange={(e) => onLimitValues({ ...limitValues, [limit.code]: e.target.value })}
                />
                {isCountInvalid(limitValues[limit.code] ?? "") && (
                  <p className="w-full text-destructive text-xs">
                    <Trans>Write a whole number with no separators, like 1000.</Trans>
                  </p>
                )}
              </div>
            );
          })}
        </fieldset>
      )}
    </div>
  );
}
