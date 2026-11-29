import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { knownTextLocale, TEXT_LOCALES } from "@marquekey/contracts/text-locales";
import type { Permission } from "@marquekey/platform/roles";
import { fieldMessageOf } from "@marquekey/ui/api-error.ts";
import { Button } from "@marquekey/ui/button.tsx";
import { Field, FormError, Textarea } from "@marquekey/ui/form.tsx";
import { PageHeader } from "@marquekey/ui/page-header.tsx";
import { LoadingOrError } from "@marquekey/ui/page-state.tsx";
import { Select } from "@marquekey/ui/select.tsx";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Type } from "lucide-react";
import { useId, useState } from "react";
import { ScopeSelect } from "../emails/emails.template-editor.tsx";
import { api } from "../infra/api.ts";
import { useAllows } from "../infra/can.ts";
import { AddLanguage, useLanguageLabel } from "../infra/language-texts.tsx";
import { useAllItems } from "../infra/paged.ts";
import type { NavEntry } from "../infra/pages.ts";
import { productListQuery } from "../products/products.queries.ts";
import { TEXTS_KEY, type TextKeyEntry, type TextLocale, textsQuery } from "./texts.queries.ts";

export const route = "/texts";

export const permission: Permission = "brands:manage";

export const nav: NavEntry = { section: "brand", label: msg`Texts`, icon: Type };

const LABELS: Record<string, { group: ReturnType<typeof msg>; label: ReturnType<typeof msg> }> = {
  "store.headline": { group: msg`Store`, label: msg`Headline` },
  "store.subtitle": { group: msg`Store`, label: msg`Subtitle` },
  "store.footer": { group: msg`Store`, label: msg`Footer` },
  "store.closed": { group: msg`Store`, label: msg`Message when the store is closed` },
  "portal.headline": { group: msg`Portal`, label: msg`Headline` },
  "portal.footer": { group: msg`Portal`, label: msg`Footer` },
  "portal.closed": { group: msg`Portal`, label: msg`Message when the portal is closed` },
  "sdk.expired": { group: msg`In your product`, label: msg`License expired` },
  "sdk.grace": { group: msg`In your product`, label: msg`License in its grace period` },
  "sdk.featureNotLicensed": { group: msg`In your product`, label: msg`Feature not included in the plan` },
  "sdk.instanceLimitReached": { group: msg`In your product`, label: msg`All activations are in use` },
  "sdk.unlicensed": { group: msg`In your product`, label: msg`No license` },
};

function TextRow({
  entry,
  locale,
  productId,
  maxCharacters,
}: {
  entry: TextKeyEntry;
  locale: TextLocale;
  productId: string | null;
  maxCharacters: number;
}) {
  const { t, i18n } = useLingui();
  const label = useLanguageLabel();
  const id = useId();
  const queryClient = useQueryClient();
  const canSave = useAllows("textOverrides.put");
  const canReset = useAllows("textOverrides.reset");
  const saved = entry.overrides.find((override) => override.locale === locale)?.value ?? "";
  const [value, setValue] = useState(saved);
  const refresh = () => queryClient.invalidateQueries({ queryKey: TEXTS_KEY });
  const save = useMutation({
    mutationFn: () => api("PUT", `/v1/text-overrides/${entry.textKey}`, { locale, productId, value }),
    onSuccess: refresh,
  });
  const reset = useMutation({
    mutationFn: () =>
      api(
        "DELETE",
        `/v1/text-overrides/${entry.textKey}?locale=${locale}${productId ? `&productId=${productId}` : ""}`,
      ),
    onSuccess: async () => {
      await refresh();
      setValue("");
    },
  });
  const textLabel = LABELS[entry.textKey]?.label;
  return (
    <li>
      <form
        className="flex flex-col gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          save.mutate();
        }}
      >
        <Field
          label={textLabel ? i18n._(textLabel) : entry.textKey}
          htmlFor={id}
          error={fieldMessageOf(save.error, "value")}
          hint={saved === "" ? t`Using the default text.` : undefined}
        >
          <Textarea
            id={id}
            rows={2}
            maxLength={maxCharacters}
            readOnly={!canSave}
            dir={label(locale).dir}
            value={value}
            onChange={(event) => setValue(event.target.value)}
          />
        </Field>
        <div className="flex flex-wrap items-center gap-2">
          {canSave && (
            <Button
              type="submit"
              size="sm"
              isLoading={save.isPending}
              disabled={value.trim() === "" || value === saved}
            >
              <Trans>Save</Trans>
            </Button>
          )}
          {canReset && saved !== "" && (
            <Button type="button" variant="ghost" size="sm" isLoading={reset.isPending} onClick={() => reset.mutate()}>
              <Trans>Use the default</Trans>
            </Button>
          )}
        </div>
        <FormError error={save.error ?? reset.error} />
      </form>
    </li>
  );
}

export function Page() {
  const { t, i18n } = useLingui();
  const localeId = useId();
  const [productId, setProductId] = useState<string | null>(null);
  const [locale, setLocale] = useState<TextLocale>("en");
  const [added, setAdded] = useState<string[]>([]);
  const languageLabel = useLanguageLabel();
  const canListProducts = useAllows("products.list");
  const products = useAllItems({ ...productListQuery(false), enabled: canListProducts });
  const texts = useQuery(textsQuery(productId));
  const groups = new Map<string, TextKeyEntry[]>();
  for (const entry of texts.data?.keys ?? []) {
    const group = LABELS[entry.textKey]?.group;
    const name = group ? i18n._(group) : entry.textKey;
    groups.set(name, [...(groups.get(name) ?? []), entry]);
  }
  const saved = new Set((texts.data?.keys ?? []).flatMap((entry) => entry.overrides.map((o) => o.locale)));
  const languages = [
    ...TEXT_LOCALES.map((option) => option.code as string),
    ...[...saved, ...added, locale].filter((key, index, all) => !knownTextLocale(key) && all.indexOf(key) === index),
  ];
  return (
    <>
      <title>{t`Texts`}</title>
      <PageHeader
        icon={Type}
        title={t`Texts`}
        description={t`Change what your store, portal and product say. Anything you leave empty uses the default text in that language.`}
      />
      <div className="mb-6 grid gap-3 sm:grid-cols-2">
        <ScopeSelect
          products={products.items.map((product) => ({ id: product.id, name: product.name }))}
          value={productId}
          onChange={setProductId}
        />
        <Field label={t`Language`} htmlFor={localeId}>
          <Select id={localeId} value={locale} onChange={(event) => setLocale(event.target.value)}>
            {languages.map((key) => (
              <option key={key} value={key}>
                {languageLabel(key).name}
              </option>
            ))}
          </Select>
        </Field>
        <AddLanguage
          taken={languages}
          onAdd={(key) => {
            setAdded((current) => [...current, key]);
            setLocale(key);
          }}
        />
      </div>
      {texts.data ? (
        <div className="flex flex-col gap-8">
          {[...groups].map(([group, entries]) => (
            <section key={group} className="flex flex-col gap-4">
              <h2 className="font-semibold text-lg">{group}</h2>
              <ul className="flex max-w-2xl flex-col gap-5">
                {entries.map((entry) => (
                  <TextRow
                    key={`${productId}:${locale}:${entry.textKey}:${entry.overrides.find((o) => o.locale === locale)?.updatedAt}`}
                    entry={entry}
                    locale={locale}
                    productId={productId}
                    maxCharacters={texts.data.maxCharacters}
                  />
                ))}
              </ul>
            </section>
          ))}
        </div>
      ) : (
        <LoadingOrError error={texts.error} />
      )}
    </>
  );
}
