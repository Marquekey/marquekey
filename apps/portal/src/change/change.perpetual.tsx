import { plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { fieldMessageOf } from "@marquekey/ui/api-error.ts";
import { Button } from "@marquekey/ui/button.tsx";
import { Field, FormError, Input } from "@marquekey/ui/form.tsx";
import { Select } from "@marquekey/ui/select.tsx";
import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { api } from "../infra/api.ts";
import { leaveTo } from "../infra/mode.ts";
import { formatMoney } from "../infra/money.ts";
import type { ChangeOptions, PortalLicenseDetail } from "../infra/types.ts";

interface Checkout {
  url: string;
}

function InstancesForm({ license, options }: { license: PortalLicenseDetail; options: ChangeOptions }) {
  const { t } = useLingui();
  const [draft, setDraft] = useState(String(license.maxActivations + 1));
  const start = useMutation({
    mutationFn: () =>
      api<Checkout>("POST", `/v1/portal/licenses/${license.id}/extension`, {
        instances: Number.parseInt(draft, 10),
        addons: [],
      }),
    onSuccess: (checkout) => leaveTo(checkout.url),
  });
  return (
    <form
      className="flex flex-col gap-4 rounded-xl border bg-card p-5"
      onSubmit={(event) => {
        event.preventDefault();
        start.mutate();
      }}
    >
      <h2 className="font-semibold">
        <Trans>Add instances</Trans>
      </h2>
      <p className="text-muted-foreground text-sm">
        <Trans>
          You have {plural(license.maxActivations, { one: "# instance", other: "# instances" })}. Choose the total you
          need and pay the difference.
        </Trans>
      </p>
      <Field label={t`Total instances`} htmlFor="extension-instances" error={fieldMessageOf(start.error, "instances")}>
        <Input
          id="extension-instances"
          type="number"
          inputMode="numeric"
          min={license.maxActivations + 1}
          max={options.instancesMax}
          required
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
        />
      </Field>
      <FormError error={start.error} />
      <div>
        <Button type="submit" isLoading={start.isPending}>
          <Trans>Continue to payment</Trans>
        </Button>
      </div>
    </form>
  );
}

function AddonsForm({ license, options }: { license: PortalLicenseDetail; options: ChangeOptions }) {
  const [drafts, setDrafts] = useState<Record<string, string>>(() =>
    Object.fromEntries(options.perpetualAddons.map((addon) => [addon.id, String(addon.units)])),
  );
  const raised = options.perpetualAddons.flatMap((addon) => {
    const units = Number.parseInt(drafts[addon.id] ?? "", 10);
    return units > addon.units && units <= addon.maxUnits ? [{ addonId: addon.id, units }] : [];
  });
  const start = useMutation({
    mutationFn: () =>
      api<Checkout>("POST", `/v1/portal/licenses/${license.id}/extension`, {
        instances: license.maxActivations,
        addons: raised,
      }),
    onSuccess: (checkout) => leaveTo(checkout.url),
  });
  return (
    <form
      className="flex flex-col gap-4 rounded-xl border bg-card p-5"
      onSubmit={(event) => {
        event.preventDefault();
        start.mutate();
      }}
    >
      <h2 className="font-semibold">
        <Trans>Raise limits</Trans>
      </h2>
      <p className="text-muted-foreground text-sm">
        <Trans>Choose the new total for each limit and pay the difference.</Trans>
      </p>
      {options.perpetualAddons.map((addon) => {
        const price = formatMoney(addon.unitOnce, options.currency);
        const current = addon.units;
        return (
          <Field
            key={addon.id}
            label={addon.label}
            htmlFor={`extension-${addon.id}`}
            hint={
              <Trans>
                You have {current}. Each extra unit costs {price} per instance.
              </Trans>
            }
          >
            <Input
              id={`extension-${addon.id}`}
              name={addon.id}
              type="number"
              inputMode="numeric"
              autoComplete="off"
              min={addon.units}
              max={addon.maxUnits}
              required
              value={drafts[addon.id] ?? ""}
              onChange={(event) => {
                const { value } = event.target;
                setDrafts((current) => ({ ...current, [addon.id]: value }));
              }}
            />
          </Field>
        );
      })}
      <FormError error={start.error} />
      <div>
        <Button type="submit" disabled={raised.length === 0} isLoading={start.isPending}>
          <Trans>Continue to payment</Trans>
        </Button>
      </div>
    </form>
  );
}

export function ExtensionForm({ license, options }: { license: PortalLicenseDetail; options: ChangeOptions }) {
  return (
    <>
      {options.instancesMax > license.maxActivations && <InstancesForm license={license} options={options} />}
      {options.perpetualAddons.length > 0 && <AddonsForm license={license} options={options} />}
    </>
  );
}

export function SupportForm({ license, options }: { license: PortalLicenseDetail; options: ChangeOptions }) {
  const { t } = useLingui();
  const choices = options.supportLevels.filter(
    (level) => level.slug !== license.supportLevel && level.monthlyAmount > 0,
  );
  const [level, setLevel] = useState(choices[0]?.slug ?? "");
  const start = useMutation({
    mutationFn: () => api<Checkout>("POST", `/v1/portal/licenses/${license.id}/support`, { supportLevel: level }),
    onSuccess: (checkout) => leaveTo(checkout.url),
  });
  if (choices.length === 0) {
    return null;
  }
  return (
    <form
      className="flex flex-col gap-4 rounded-xl border bg-card p-5"
      onSubmit={(event) => {
        event.preventDefault();
        start.mutate();
      }}
    >
      <h2 className="font-semibold">
        <Trans>Add support</Trans>
      </h2>
      <Field label={t`Support level`} htmlFor="support-level" error={fieldMessageOf(start.error, "supportLevel")}>
        <Select id="support-level" value={level} onChange={(event) => setLevel(event.target.value)}>
          {choices.map((choice) => (
            <option key={choice.slug} value={choice.slug}>
              {choice.name}
            </option>
          ))}
        </Select>
      </Field>
      <FormError error={start.error} />
      <div>
        <Button type="submit" isLoading={start.isPending}>
          <Trans>Continue to payment</Trans>
        </Button>
      </div>
    </form>
  );
}
