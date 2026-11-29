import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import type { Permission } from "@marquekey/platform/roles";
import { fieldMessageOf } from "@marquekey/ui/api-error.ts";
import { Button, buttonVariants } from "@marquekey/ui/button.tsx";
import { cn } from "@marquekey/ui/class-names.ts";
import { ConfirmDialog } from "@marquekey/ui/confirm-dialog.tsx";
import { Field, FormError, Input, Notice } from "@marquekey/ui/form.tsx";
import { FormCard, FormSection } from "@marquekey/ui/form-section.tsx";
import { PageHeader } from "@marquekey/ui/page-header.tsx";
import { LoadingOrError } from "@marquekey/ui/page-state.tsx";
import { useDebouncedValue } from "@marquekey/ui/search-input.tsx";
import { Select } from "@marquekey/ui/select.tsx";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Palette as PaletteIcon } from "lucide-react";
import { useId, useState } from "react";
import { api } from "../infra/api.ts";
import { LiveWrites } from "../infra/live-writes.tsx";
import type { NavEntry } from "../infra/pages.ts";
import { useCurrentVendor } from "../infra/session.ts";
import { BrandPreview } from "./brand.preview.tsx";
import {
  type AssetKind,
  assetUrl,
  BRAND_COLOR_KEYS,
  BRAND_KEY,
  BRAND_SCHEMES,
  type Brand,
  type BrandColorKey,
  type BrandColors,
  type BrandFont,
  type BrandScheme,
  brandQuery,
  DEFAULT_COLORS,
  HEX_COLOR,
  previewQuery,
} from "./brand.queries.ts";

export const route = "/brand";

export const permission: Permission = "brands:manage";

export const nav: NavEntry = { section: "brand", label: msg`Brand`, icon: PaletteIcon };

interface Draft {
  name: string;
  legalName: string;
  colors: BrandColors;
  font: BrandFont;
  radius: number;
  supportEmail: string;
  supportUrl: string;
  termsUrl: string;
  privacyUrl: string;
}

function draftOf(brand: Brand | null | undefined, vendorName: string): Draft {
  return {
    name: brand?.name ?? vendorName,
    legalName: brand?.legalName ?? "",
    colors: brand?.colors ?? DEFAULT_COLORS,
    font: brand?.font ?? "inter",
    radius: brand?.radius ?? 8,
    supportEmail: brand?.supportEmail ?? "",
    supportUrl: brand?.supportUrl ?? "",
    termsUrl: brand?.termsUrl ?? "",
    privacyUrl: brand?.privacyUrl ?? "",
  };
}

const nullable = (value: string) => (value.trim() === "" ? null : value.trim());

function bodyOf(draft: Draft) {
  return {
    name: draft.name.trim(),
    legalName: nullable(draft.legalName),
    colors: draft.colors,
    font: draft.font,
    radius: draft.radius,
    supportEmail: nullable(draft.supportEmail),
    supportUrl: nullable(draft.supportUrl),
    termsUrl: nullable(draft.termsUrl),
    privacyUrl: nullable(draft.privacyUrl),
  };
}

function areColorsValid(colors: BrandColors) {
  return BRAND_SCHEMES.every((scheme) => BRAND_COLOR_KEYS.every((key) => HEX_COLOR.test(colors[scheme][key])));
}

function ColorField({ label, value, onChange }: { label: string; value: string; onChange: (value: string) => void }) {
  const id = useId();
  const isValid = HEX_COLOR.test(value);
  return (
    <Field label={label} htmlFor={id}>
      <div className="flex items-center gap-2">
        <input
          type="color"
          aria-label={label}
          value={isValid ? value.toLowerCase() : "#000000"}
          onChange={(event) => onChange(event.target.value)}
          className="size-9 shrink-0 cursor-pointer rounded-lg border border-input/70 bg-card p-1 pointer-coarse:size-11"
        />
        <Input
          id={id}
          value={value}
          spellCheck={false}
          autoComplete="off"
          maxLength={7}
          aria-invalid={!isValid}
          className="font-mono"
          onChange={(event) => onChange(event.target.value)}
        />
      </div>
    </Field>
  );
}

function AssetRow({
  brand,
  kind,
  label,
  hint,
  accept,
}: {
  brand: Brand;
  kind: AssetKind;
  label: string;
  hint: string;
  accept: string;
}) {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const inputId = useId();
  const asset = brand.assets[kind];
  const url = assetUrl(brand, kind);
  const refresh = () => queryClient.invalidateQueries({ queryKey: BRAND_KEY });
  const upload = useMutation({
    mutationFn: async (file: File) => {
      const bytes = new Uint8Array(await file.arrayBuffer());
      let binary = "";
      for (let at = 0; at < bytes.length; at += 0x8000) {
        binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
      }
      return api("PUT", `/v1/brands/${brand.id}/assets/${kind}`, { data: btoa(binary) });
    },
    onSuccess: refresh,
  });
  const [isRemoving, setIsRemoving] = useState(false);
  const remove = useMutation({
    mutationFn: () => api("DELETE", `/v1/brands/${brand.id}/assets/${kind}`),
    onSuccess: async () => {
      await refresh();
      setIsRemoving(false);
    },
  });
  return (
    <li className="flex flex-col gap-2 py-3 first:pt-0 last:pb-0">
      <div className="flex flex-wrap items-center gap-3">
        <span
          className="flex h-12 w-24 shrink-0 items-center justify-center overflow-hidden rounded-lg border bg-muted"
          aria-hidden="true"
        >
          {url && kind !== "font_woff2" ? (
            <img src={url} alt="" className="max-h-10 max-w-20 object-contain" />
          ) : (
            <span className="text-muted-foreground text-xs">{asset ? "Aa" : "-"}</span>
          )}
        </span>
        <div className="min-w-0 flex-1">
          <p className="font-medium text-sm">{label}</p>
          <p className="text-muted-foreground text-xs">{hint}</p>
        </div>
        <div className="flex items-center gap-2">
          <label
            htmlFor={inputId}
            className={cn(
              buttonVariants({ variant: "outline", size: "sm" }),
              "cursor-pointer has-focus-visible:ring-2 has-focus-visible:ring-ring",
              upload.isPending && "pointer-events-none opacity-60",
            )}
          >
            {asset ? <Trans>Replace</Trans> : <Trans>Upload</Trans>}
            <input
              id={inputId}
              type="file"
              accept={accept}
              className="sr-only"
              disabled={upload.isPending}
              aria-label={t`Upload ${label}`}
              onChange={(event) => {
                const file = event.currentTarget.files?.[0];
                event.currentTarget.value = "";
                if (file) {
                  upload.mutate(file);
                }
              }}
            />
          </label>
          {asset && (
            <Button variant="ghost" size="sm" onClick={() => setIsRemoving(true)}>
              <Trans>Remove</Trans>
            </Button>
          )}
        </div>
      </div>
      <FormError error={upload.error ?? (isRemoving ? undefined : remove.error)} />
      <ConfirmDialog
        open={isRemoving}
        onClose={() => setIsRemoving(false)}
        title={t`Remove ${label}?`}
        description={t`Your store and portal go back to the default for this asset.`}
        confirmLabel={t`Remove`}
        onConfirm={() => remove.mutate()}
        isPending={remove.isPending}
        error={remove.error}
      />
    </li>
  );
}

function ColorGroup({
  scheme,
  colors,
  onChange,
}: {
  scheme: BrandScheme;
  colors: BrandColors[BrandScheme];
  onChange: (key: BrandColorKey, value: string) => void;
}) {
  const { t } = useLingui();
  const labels: Record<BrandColorKey, string> = {
    primary: t`Primary`,
    accent: t`Accent`,
    background: t`Background`,
    foreground: t`Text`,
  };
  return (
    <fieldset className="flex flex-col gap-3 rounded-xl border p-4">
      <legend className="px-1 font-medium text-sm">{scheme === "light" ? t`Light mode` : t`Dark mode`}</legend>
      <div className="grid gap-3 sm:grid-cols-2">
        {BRAND_COLOR_KEYS.map((key) => (
          <ColorField key={key} label={labels[key]} value={colors[key]} onChange={(value) => onChange(key, value)} />
        ))}
      </div>
    </fieldset>
  );
}

function BrandForm({ brand, vendorName }: { brand: Brand | null; vendorName: string }) {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const ids = { name: useId(), legal: useId(), font: useId(), radius: useId() };
  const supportIds = { email: useId(), url: useId(), terms: useId(), privacy: useId() };
  const [draft, setDraft] = useState(() => draftOf(brand, vendorName));
  const [isSaved, setIsSaved] = useState(false);
  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => {
    setIsSaved(false);
    setDraft((current) => ({ ...current, [key]: value }));
  };
  const setColor = (scheme: BrandScheme, key: BrandColorKey, value: string) =>
    set("colors", { ...draft.colors, [scheme]: { ...draft.colors[scheme], [key]: value } });
  const colorsValid = areColorsValid(draft.colors);
  const settled = useDebouncedValue(draft.colors, 250);
  const preview = useQuery({
    ...previewQuery(settled),
    enabled: areColorsValid(settled),
    placeholderData: keepPreviousData,
  });
  const failures = colorsValid && settled === draft.colors ? (preview.data?.failures ?? []) : [];
  const save = useMutation({
    mutationFn: () =>
      brand
        ? api<Brand>("PATCH", `/v1/brands/${brand.id}`, bodyOf(draft))
        : api<Brand>("POST", "/v1/brands", bodyOf(draft)),
    onSuccess: async () => {
      setIsSaved(true);
      await queryClient.invalidateQueries({ queryKey: BRAND_KEY });
    },
  });
  const palettes = preview.data?.palettes ?? brand?.palettes;
  const logoLight = brand ? assetUrl(brand, "logo_light") : null;
  const logoDark = brand ? (assetUrl(brand, "logo_dark") ?? logoLight) : null;
  const fontOptions: { value: BrandFont; label: string; isDisabled?: boolean }[] = [
    { value: "inter", label: t`Inter` },
    { value: "system", label: t`System font` },
    { value: "serif", label: t`Serif` },
    { value: "mono", label: t`Monospace` },
    { value: "custom", label: t`Your own font file`, isDisabled: !brand?.assets.font_woff2 },
  ];
  const assetFields: { kind: AssetKind; label: string; hint: string; accept: string }[] = [
    { kind: "logo_light", label: t`Logo`, hint: t`SVG or PNG. Shown on light backgrounds.`, accept: ".svg,.png" },
    {
      kind: "logo_dark",
      label: t`Logo for dark mode`,
      hint: t`Optional. Without it, dark mode uses the logo.`,
      accept: ".svg,.png",
    },
    { kind: "favicon", label: t`Favicon`, hint: t`SVG, PNG or ICO.`, accept: ".svg,.png,.ico" },
    { kind: "font_woff2", label: t`Font`, hint: t`A WOFF2 file. Choose it under Typography.`, accept: ".woff2" },
  ];

  return (
    <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,1fr)_26rem]">
      <div className="flex min-w-0 flex-col gap-6">
        <FormCard
          id="brand-form"
          label={t`Brand`}
          onSubmit={(event) => {
            event.preventDefault();
            save.mutate();
          }}
          actions={
            <>
              {isSaved && (
                <span role="status" className="mr-auto text-muted-foreground text-sm">
                  <Trans>Saved</Trans>
                </span>
              )}
              <Button type="submit" isLoading={save.isPending} disabled={!colorsValid || failures.length > 0}>
                {brand ? <Trans>Save changes</Trans> : <Trans>Create brand</Trans>}
              </Button>
            </>
          }
        >
          <FormSection title={t`Identity`} description={t`Shown in your store, your portal and your emails.`}>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label={t`Brand name`} htmlFor={ids.name} error={fieldMessageOf(save.error, "name")}>
                <Input
                  id={ids.name}
                  required
                  maxLength={80}
                  value={draft.name}
                  onChange={(event) => set("name", event.target.value)}
                />
              </Field>
              <Field
                label={t`Legal name`}
                htmlFor={ids.legal}
                error={fieldMessageOf(save.error, "legalName")}
                hint={t`Shown in the footer of emails.`}
              >
                <Input
                  id={ids.legal}
                  maxLength={120}
                  value={draft.legalName}
                  onChange={(event) => set("legalName", event.target.value)}
                />
              </Field>
            </div>
          </FormSection>
          <FormSection
            title={t`Colors`}
            description={t`Pick four colors per mode. Buttons, links and surfaces are derived from them.`}
          >
            <div className="grid gap-3 lg:grid-cols-2">
              {BRAND_SCHEMES.map((scheme) => (
                <ColorGroup
                  key={scheme}
                  scheme={scheme}
                  colors={draft.colors[scheme]}
                  onChange={(key, value) => setColor(scheme, key, value)}
                />
              ))}
            </div>
            {failures.map((failure) => (
              <Notice key={`${failure.scheme}-${failure.foreground}`} tone="warning">
                <span className="flex flex-wrap items-center gap-2">
                  <span>
                    {failure.scheme === "light" ? (
                      <Trans>
                        Light mode: {failure.foreground === "primary" ? t`primary` : t`text`} has {failure.ratio}:1
                        against the background and needs {failure.minimum}:1.
                      </Trans>
                    ) : (
                      <Trans>
                        Dark mode: {failure.foreground === "primary" ? t`primary` : t`text`} has {failure.ratio}:1
                        against the background and needs {failure.minimum}:1.
                      </Trans>
                    )}
                  </span>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => setColor(failure.scheme, failure.foreground, failure.suggestion)}
                  >
                    <Trans>Use {failure.suggestion}</Trans>
                  </Button>
                </span>
              </Notice>
            ))}
          </FormSection>
          <FormSection title={t`Typography and shape`}>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label={t`Font`} htmlFor={ids.font} error={fieldMessageOf(save.error, "font")}>
                <Select
                  id={ids.font}
                  value={draft.font}
                  onChange={(event) => set("font", event.target.value as BrandFont)}
                >
                  {fontOptions.map((option) => (
                    <option key={option.value} value={option.value} disabled={option.isDisabled}>
                      {option.label}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field
                label={t`Corner radius: ${draft.radius}px`}
                htmlFor={ids.radius}
                error={fieldMessageOf(save.error, "radius")}
              >
                <input
                  id={ids.radius}
                  type="range"
                  min={0}
                  max={24}
                  step={2}
                  value={draft.radius}
                  onChange={(event) => set("radius", Number(event.target.value))}
                  className="h-9 w-full accent-primary pointer-coarse:h-11"
                />
              </Field>
            </div>
          </FormSection>
          <FormSection
            title={t`Support and legal`}
            description={t`Linked from the footer of the store and the portal.`}
          >
            <div className="grid gap-3 sm:grid-cols-2">
              <Field
                label={t`Support email`}
                htmlFor={supportIds.email}
                error={fieldMessageOf(save.error, "supportEmail")}
              >
                <Input
                  id={supportIds.email}
                  type="email"
                  autoComplete="off"
                  value={draft.supportEmail}
                  onChange={(event) => set("supportEmail", event.target.value)}
                />
              </Field>
              <Field
                label={t`Support URL`}
                htmlFor={supportIds.url}
                error={fieldMessageOf(save.error, "supportUrl")}
                hint={t`https only.`}
              >
                <Input
                  id={supportIds.url}
                  type="url"
                  autoComplete="off"
                  value={draft.supportUrl}
                  onChange={(event) => set("supportUrl", event.target.value)}
                />
              </Field>
              <Field label={t`Terms URL`} htmlFor={supportIds.terms} error={fieldMessageOf(save.error, "termsUrl")}>
                <Input
                  id={supportIds.terms}
                  type="url"
                  autoComplete="off"
                  value={draft.termsUrl}
                  onChange={(event) => set("termsUrl", event.target.value)}
                />
              </Field>
              <Field
                label={t`Privacy URL`}
                htmlFor={supportIds.privacy}
                error={fieldMessageOf(save.error, "privacyUrl")}
              >
                <Input
                  id={supportIds.privacy}
                  type="url"
                  autoComplete="off"
                  value={draft.privacyUrl}
                  onChange={(event) => set("privacyUrl", event.target.value)}
                />
              </Field>
            </div>
          </FormSection>
          <FormError error={save.error} />
        </FormCard>
        <section className="flex flex-col gap-3 rounded-xl border bg-card p-5 sm:p-6">
          <FormSection title={t`Logos and font files`}>
            {brand ? (
              <ul className="flex flex-col divide-y">
                {assetFields.map((field) => (
                  <AssetRow key={field.kind} brand={brand} {...field} />
                ))}
              </ul>
            ) : (
              <p className="text-muted-foreground text-sm">
                <Trans>Create the brand first, then upload its logos.</Trans>
              </p>
            )}
          </FormSection>
        </section>
      </div>
      <div className="xl:sticky xl:top-6">
        {palettes ? (
          <BrandPreview
            palettes={palettes}
            brand={{
              name: draft.name || vendorName,
              legalName: draft.legalName,
              radius: draft.radius,
              font: draft.font,
              logo: { light: logoLight, dark: logoDark },
            }}
          />
        ) : (
          <LoadingOrError error={preview.error} />
        )}
      </div>
    </div>
  );
}

export function Page() {
  const { t } = useLingui();
  const brand = useQuery(brandQuery);
  const vendorName = useCurrentVendor()?.name ?? "";
  return (
    <div className="flex max-w-6xl flex-col gap-6">
      <title>{t`Brand`}</title>
      <PageHeader
        icon={PaletteIcon}
        title={t`Brand`}
        description={t`Your name, logo and colors in the store, the portal and the emails your customers receive.`}
      />
      {brand.isPending || brand.error ? (
        <LoadingOrError error={brand.error} />
      ) : (
        <LiveWrites operation="brands.update">
          <BrandForm key={brand.data?.id ?? "new"} brand={brand.data} vendorName={vendorName} />
        </LiveWrites>
      )}
    </div>
  );
}
