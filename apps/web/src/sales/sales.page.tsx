import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import type { Permission } from "@marquekey/platform/roles";
import { ApiError, fieldMessageOf } from "@marquekey/ui/api-error.ts";
import { Button } from "@marquekey/ui/button.tsx";
import { ChoiceCard } from "@marquekey/ui/choice-card.tsx";
import { ConfirmDialog } from "@marquekey/ui/confirm-dialog.tsx";
import { EmptyState } from "@marquekey/ui/empty-state.tsx";
import { Checkbox, Field, FormError, Input, Notice, Textarea } from "@marquekey/ui/form.tsx";
import { ListCard } from "@marquekey/ui/list-card.tsx";
import { PageHeader } from "@marquekey/ui/page-header.tsx";
import { LoadingOrError } from "@marquekey/ui/page-state.tsx";
import { Switch } from "@marquekey/ui/switch.tsx";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Package, Store } from "lucide-react";
import { useId, useState } from "react";
import { chatIntegrationsQuery } from "../chat-integrations/chat-integrations.queries.ts";
import { CountField } from "../infra/amount-fields.tsx";
import { isCountInvalid, optionalCount } from "../infra/amounts.ts";
import { api } from "../infra/api.ts";
import { useCan } from "../infra/can.ts";
import { useMode } from "../infra/mode.ts";
import { useAllItems } from "../infra/paged.ts";
import type { NavEntry } from "../infra/pages.ts";
import { useProductScope } from "../infra/product-scope.ts";
import { useSalesLabels } from "./sales.labels.ts";
import {
  type Missing,
  SALE_MODES,
  type SaleModeResult,
  STORE_SETTINGS_KEY,
  type StoreSettings,
  SWITCHES,
  type Switch as SwitchName,
  storeSettingsQuery,
} from "./sales.queries.ts";

export const route = "/sales";

export const permission: Permission = "store:manage";

export const nav: NavEntry = { section: "sales", label: msg`Sales mode`, icon: Store };

function missingOf(error: unknown): Missing[] {
  if (!(error instanceof ApiError) || !Array.isArray(error.problem.items)) {
    return [];
  }
  const failures = error.problem.items as { missing: Missing[] }[];
  return [...new Set(failures.flatMap((failure) => failure.missing))];
}

const MISSING_TARGETS = {
  published_plan: { page: "/sales/pricing" },
  stripe_connection: { page: "/sales/stripe" },
  trial_plan: { page: "/plans/new" },
  external_payment_source: { page: "/sales/providers" },
  went_live: { page: "/products/$id" },
  portal: { anchor: "switch-portalEnabled" },
  contact_destination: { anchor: "contact-sales-card" },
  stripe_emails_confirmation: { anchor: "stripe-emails-confirmation" },
} as const satisfies Record<Missing, { page: string } | { anchor: string }>;

function MissingLink({ item, productId, children }: { item: Missing; productId: string; children: string }) {
  const className = "underline underline-offset-4";
  const target = MISSING_TARGETS[item];
  if ("anchor" in target) {
    return (
      <a href={`#${target.anchor}`} className={className}>
        {children}
      </a>
    );
  }
  return (
    <Link to={target.page} params={{ id: productId }} className={className}>
      {children}
    </Link>
  );
}

function useSettingsMutation(productId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (patch: Record<string, unknown>) =>
      api<StoreSettings>("PATCH", `/v1/store-settings/${productId}`, patch),
    onSuccess: (settings) => queryClient.setQueryData([...STORE_SETTINGS_KEY, productId], settings),
  });
}

function SaleModeCard({ settings }: { settings: StoreSettings }) {
  const canManage = useCan("store:manage", "write", "live");
  const { t } = useLingui();
  const labels = useSalesLabels();
  const queryClient = useQueryClient();
  const [confirmed, setConfirmed] = useState(false);
  const [pendingMode, setPendingMode] = useState<string | null>(null);
  const [mode] = useMode();
  const apply = useMutation({
    mutationFn: (saleMode: string) =>
      api<SaleModeResult>("POST", `/v1/products/${settings.productId}/sale-mode`, {
        saleMode,
        ...(confirmed ? { confirmStripeEmails: true } : {}),
      }),
    onSuccess: (result) => queryClient.setQueryData([...STORE_SETTINGS_KEY, settings.productId], result.settings),
  });
  return (
    <ListCard
      title={t`Sale mode`}
      description={t`A preset for the switches below. After choosing it, each switch changes on its own and existing licenses, subscriptions and trials are never touched.`}
    >
      <fieldset className="m-0 grid gap-3 border-0 p-0 sm:grid-cols-3">
        <legend className="sr-only">{t`Sale mode`}</legend>
        {SALE_MODES.map((key) => (
          <ChoiceCard
            key={key}
            selected={settings.saleMode === key}
            disabled={!canManage}
            onSelect={() => {
              if (!canManage) {
                return;
              }
              if (mode === "live") {
                setPendingMode(key);
              } else {
                apply.mutate(key);
              }
            }}
            title={labels.mode[key].title}
            description={labels.mode[key].text}
          />
        ))}
      </fieldset>
      {mode === "live" && canManage && (
        <Checkbox
          label={t`Stripe emails and retries are set up in my Stripe account`}
          checked={confirmed}
          onChange={(event) => setConfirmed(event.target.checked)}
        />
      )}
      <ConfirmDialog
        open={pendingMode !== null}
        onClose={() => setPendingMode(null)}
        title={t`Change the live sale mode?`}
        description={t`The preset changes the switches of your live store right away. Existing licenses, subscriptions and trials are never touched.`}
        confirmLabel={t`Change sale mode`}
        onConfirm={() => pendingMode && apply.mutate(pendingMode)}
      />
      <FormError error={apply.error} />
      {apply.data && apply.data.skipped.length > 0 && (
        <Notice tone="warning">
          <span className="block font-medium">
            <Trans>Some switches could not be turned on.</Trans>
          </span>
          <ul className="mt-1 list-disc pl-5">
            {apply.data.skipped.map((entry) => (
              <li key={entry.switch}>
                {labels.switches[entry.switch].title}:{" "}
                {entry.missing.map((item, index) => (
                  <span key={item}>
                    {index > 0 && ", "}
                    <MissingLink item={item} productId={settings.productId}>
                      {labels.missing[item]}
                    </MissingLink>
                  </span>
                ))}
              </li>
            ))}
          </ul>
        </Notice>
      )}
    </ListCard>
  );
}

function SwitchesCard({ settings }: { settings: StoreSettings }) {
  const canManage = useCan("store:manage");
  const { t } = useLingui();
  const labels = useSalesLabels();
  const [mode] = useMode();
  const [confirmed, setConfirmed] = useState(false);
  const update = useSettingsMutation(settings.productId);
  const missing = missingOf(update.error);
  const toggle = (name: SwitchName, value: boolean) =>
    update.mutate({ [name]: value, ...(value && confirmed ? { confirmStripeEmails: true } : {}) });
  return (
    <ListCard
      title={t`Switches`}
      description={t`Turning one off never deletes data or changes licenses already issued. Payments already made are still fulfilled.`}
    >
      <ul className="flex flex-col divide-y rounded-lg border">
        {SWITCHES.map((name) => (
          <li key={name} id={`switch-${name}`} className="flex items-start gap-3 px-3 py-3">
            <div className="min-w-0 flex-1">
              <p className="font-medium text-sm">{labels.switches[name].title}</p>
              <p className="text-muted-foreground text-xs">{labels.switches[name].requirement}</p>
            </div>
            <Switch
              label={labels.switches[name].title}
              checked={settings[name]}
              disabled={!canManage || update.isPending}
              onCheckedChange={(value) => toggle(name, value)}
            />
          </li>
        ))}
      </ul>
      {mode === "live" && canManage && (
        <div id="stripe-emails-confirmation">
          <Checkbox
            label={t`Stripe emails and retries are set up in my Stripe account`}
            checked={confirmed}
            onChange={(event) => setConfirmed(event.target.checked)}
          />
        </div>
      )}
      {missing.length > 0 ? (
        <div role="alert" className="text-destructive text-sm">
          <p className="font-medium">
            <Trans>That switch cannot be turned on yet:</Trans>
          </p>
          <ul className="list-disc pl-5">
            {missing.map((item) => (
              <li key={item}>
                <MissingLink item={item} productId={settings.productId}>
                  {labels.missing[item]}
                </MissingLink>
              </li>
            ))}
          </ul>
        </div>
      ) : (
        <FormError error={update.error} />
      )}
    </ListCard>
  );
}

function ContactAndTrialCard({ settings }: { settings: StoreSettings }) {
  const canManage = useCan("store:manage");
  const { t } = useLingui();
  const ids = { emails: useId(), days: useId() };
  const [mode] = useMode();
  const channels = useAllItems(chatIntegrationsQuery(mode)).items;
  const [emails, setEmails] = useState(settings.contactSales.emails.join("\n"));
  const [days, setDays] = useState(settings.trial.days === null ? "" : String(settings.trial.days));
  const [chatIds, setChatIds] = useState(settings.contactSales.chatIntegrationIds);
  const update = useSettingsMutation(settings.productId);
  const toggleChannel = (id: string, checked: boolean) =>
    setChatIds((current) => (checked ? [...new Set([...current, id])] : current.filter((item) => item !== id)));
  return (
    <ListCard
      title={t`Contact sales and trials`}
      description={t`Where requests from the store arrive, and how long a trial lasts.`}
    >
      <form
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          update.mutate({
            contactSales: {
              emails: emails
                .split(/[\s,;]+/)
                .map((email) => email.trim())
                .filter(Boolean),
              chatIntegrationIds: chatIds,
            },
            trial: { days: optionalCount(days) },
          });
        }}
      >
        <Field
          label={t`Contact sales emails`}
          htmlFor={ids.emails}
          error={fieldMessageOf(update.error, "contactSales.emails")}
          hint={t`One address per line.`}
        >
          <Textarea
            id={ids.emails}
            disabled={!canManage}
            value={emails}
            onChange={(event) => setEmails(event.target.value)}
          />
        </Field>
        <fieldset className="m-0 flex flex-col gap-2 border-0 p-0">
          <legend className="font-medium text-sm">
            <Trans>Chat channels</Trans>
          </legend>
          {channels.length === 0 ? (
            <p className="text-muted-foreground text-xs">
              <Trans>
                No chat channels in this mode. Add one in Chat integrations to get a message for each request.
              </Trans>
            </p>
          ) : (
            channels.map((channel) => (
              <Checkbox
                key={channel.id}
                label={channel.name}
                disabled={!canManage}
                checked={chatIds.includes(channel.id)}
                onChange={(event) => toggleChannel(channel.id, event.target.checked)}
              />
            ))
          )}
        </fieldset>
        <CountField
          id={ids.days}
          label={t`Trial length (days)`}
          hint={t`Empty means the product has no trial.`}
          disabled={!canManage}
          value={days}
          onChange={setDays}
        />
        <FormError error={update.error} />
        {canManage && (
          <Button type="submit" className="self-end" isLoading={update.isPending} disabled={isCountInvalid(days)}>
            <Trans>Save</Trans>
          </Button>
        )}
      </form>
    </ListCard>
  );
}

function PurchaseRulesCard({ settings }: { settings: StoreSettings }) {
  const canManage = useCan("store:manage");
  const { t } = useLingui();
  const ids = { scheme: useId(), instances: useId(), margin: useId(), dunning: useId() };
  const text = (value: number | null) => (value === null ? "" : String(value));
  const [scheme, setScheme] = useState(settings.deepLinkScheme ?? "");
  const [instances, setInstances] = useState(text(settings.instancesMax));
  const [margin, setMargin] = useState(text(settings.renewalMarginDays));
  const [dunning, setDunning] = useState(text(settings.dunningSuspendAfterDays));
  const update = useSettingsMutation(settings.productId);
  return (
    <ListCard
      title={t`Purchase rules`}
      description={t`How far a purchase can go and what happens when a renewal fails. Leave a field empty to use the default.`}
    >
      <form
        className="grid gap-4 sm:grid-cols-2"
        onSubmit={(event) => {
          event.preventDefault();
          update.mutate({
            deepLinkScheme: scheme.trim() === "" ? null : scheme.trim(),
            instancesMax: optionalCount(instances),
            renewalMarginDays: optionalCount(margin),
            dunningSuspendAfterDays: optionalCount(dunning),
          });
        }}
      >
        <Field
          label={t`App link scheme`}
          htmlFor={ids.scheme}
          error={fieldMessageOf(update.error, "deepLinkScheme")}
          hint={t`The scheme of your app, such as myapp, for the Open in app button of an activation link. Empty hides the button.`}
        >
          <Input
            id={ids.scheme}
            autoComplete="off"
            spellCheck={false}
            maxLength={32}
            disabled={!canManage}
            value={scheme}
            onChange={(event) => setScheme(event.target.value)}
          />
        </Field>
        <CountField
          id={ids.instances}
          label={t`Most instances per purchase`}
          hint={t`The most instances a customer can buy at once.`}
          disabled={!canManage}
          value={instances}
          onChange={setInstances}
        />
        <CountField
          id={ids.margin}
          label={t`Renewal margin (days)`}
          hint={t`Days before the end of a period when a renewal is charged.`}
          disabled={!canManage}
          value={margin}
          onChange={setMargin}
        />
        <CountField
          id={ids.dunning}
          label={t`Suspend after failed payment (days)`}
          hint={t`Empty means a license is never suspended for a failed payment.`}
          disabled={!canManage}
          value={dunning}
          onChange={setDunning}
        />
        <div className="flex flex-col gap-2 sm:col-span-2">
          <FormError error={update.error} />
          {canManage && (
            <Button
              type="submit"
              className="self-end"
              isLoading={update.isPending}
              disabled={[instances, margin, dunning].some(isCountInvalid)}
            >
              <Trans>Save</Trans>
            </Button>
          )}
        </div>
      </form>
    </ListCard>
  );
}

function SalesBody({ productId }: { productId: string }) {
  const canManage = useCan("store:manage");
  const settings = useQuery(storeSettingsQuery(productId));
  if (!settings.data) {
    return <LoadingOrError error={settings.error} />;
  }
  return (
    <div className="flex flex-col gap-6">
      {!canManage && (
        <Notice tone="info">
          <Trans>You can read these settings. Changing them needs an owner or admin.</Trans>
        </Notice>
      )}
      <SaleModeCard settings={settings.data} />
      <SwitchesCard settings={settings.data} />
      <div id="contact-sales-card">
        <ContactAndTrialCard key={settings.data.updatedAt} settings={settings.data} />
      </div>
      <PurchaseRulesCard key={settings.data.updatedAt} settings={settings.data} />
    </div>
  );
}

export function Page() {
  const { t } = useLingui();
  const productId = useProductScope();
  return (
    <>
      <title>{t`Sales mode`}</title>
      <PageHeader
        icon={Store}
        title={t`Sales mode`}
        description={t`How this product is sold: the store, checkout, trials, the portal and Contact sales.`}
      />
      {productId === null ? (
        <EmptyState
          icon={Package}
          title={t`Choose a product`}
          description={t`Sales settings are per product. Pick one in the product selector above.`}
        />
      ) : (
        <SalesBody productId={productId} />
      )}
    </>
  );
}
