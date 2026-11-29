import { Trans, useLingui } from "@lingui/react/macro";
import { Button, buttonVariants } from "@marquekey/ui/button.tsx";
import { EmptyState } from "@marquekey/ui/empty-state.tsx";
import { FormError, Notice } from "@marquekey/ui/form.tsx";
import { LoadingOrError } from "@marquekey/ui/page-state.tsx";
import { useSingleFlight } from "@marquekey/ui/single-flight.ts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, Navigate, useNavigate, useParams } from "@tanstack/react-router";
import { Store } from "lucide-react";
import { useId, useMemo, useState } from "react";
import { api } from "../infra/api.ts";
import { type Contact, defaultCompany } from "../infra/companies.ts";
import { CompanyPicker, NEW_COMPANY } from "../infra/company-picker.tsx";
import { leaveTo } from "../infra/mode.ts";
import { catalogQuery, meQuery } from "../infra/queries.ts";
import { parseInstance, rememberInstance, rememberReturn } from "../infra/return-to.ts";
import type { StoreCatalog, StoreQuote } from "../infra/types.ts";
import { ContactSalesLink, Unavailable } from "../infra/unavailable.tsx";
import {
  BillingSection,
  ExtrasSection,
  FeaturesSection,
  InstancesSection,
  PlanSection,
  SupportSection,
} from "./buy.sections.tsx";
import { CUSTOM, parseBilling, resolveSelection, type SelectionState } from "./buy.selection.ts";
import { QuoteSummary } from "./buy.summary.tsx";

export const route = "/$slug/buy";

function ClosedCheckout({ catalog }: { catalog: StoreCatalog }) {
  const { t } = useLingui();
  return (
    <div className="mx-auto flex max-w-lg flex-col items-center gap-4 py-10 text-center">
      <title>{t`Buying online is not available`}</title>
      <h1 className="font-semibold text-2xl">
        <Trans>Buying online is not available</Trans>
      </h1>
      <p className="text-muted-foreground text-sm">
        <Trans>Contact the team and they will set up your license.</Trans>
      </p>
      <ContactSalesLink catalog={catalog} variant="default" />
    </div>
  );
}

function NothingOnSale({ catalog }: { catalog: StoreCatalog }) {
  const { t } = useLingui();
  return (
    <EmptyState
      icon={Store}
      isPageTitle
      title={t`No plans are on sale yet`}
      description={<Trans>Contact the team to get a quote.</Trans>}
      action={<ContactSalesLink catalog={catalog} />}
    />
  );
}

function SignedInAs({ email }: { email: string }) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const switchAccount = useMutation({
    mutationFn: () => api("POST", "/v1/store/auth/logout"),
    onSuccess: async () => {
      queryClient.setQueryData(meQuery.queryKey, null);
      rememberReturn(`${window.location.pathname}${window.location.search}`);
      await navigate({ to: "/sign-in" });
    },
  });
  return (
    <div className="flex flex-col gap-1 rounded-lg border bg-muted/40 px-3 py-2 text-sm">
      <p>
        <Trans>
          Signed in as{" "}
          <strong className="break-all font-medium" translate="no">
            {email}
          </strong>
        </Trans>
      </p>
      <button
        type="button"
        className="w-fit text-link text-xs underline underline-offset-4 disabled:opacity-50"
        disabled={switchAccount.isPending}
        onClick={() => switchAccount.mutate()}
      >
        <Trans>Not you? Use another account</Trans>
      </button>
    </div>
  );
}

function BuyForm({ catalog, email, contacts }: { catalog: StoreCatalog; email: string | null; contacts: Contact[] }) {
  const { t } = useLingui();
  const signedIn = email !== null;
  const uid = useId();
  const slug = catalog.product.slug;
  const search = useMemo(() => new URLSearchParams(window.location.search), []);
  const [state, setState] = useState<SelectionState>({
    planSlug: search.get("plan"),
    billing: parseBilling(search.get("interval")),
    instances: null,
    features: search.getAll("feature"),
    units: {},
    support: null,
    offline: false,
  });
  const [buyingFor, setBuyingFor] = useState<string | null>(null);
  const [companyName, setCompanyName] = useState("");
  const instance = parseInstance(search.get("instance"));
  const targetLicenseId = search.get("license");
  const patch = (next: Partial<SelectionState>) => setState((current) => ({ ...current, ...next }));
  const selection = resolveSelection(catalog, state);
  const { plan, isCustom, body } = selection;

  const quote = useQuery({
    queryKey: ["quote", slug, body],
    queryFn: () => api<StoreQuote>("POST", `/v1/store/${encodeURIComponent(slug)}/quote`, body),
    enabled: body !== null,
    placeholderData: (previous) => previous,
    retry: false,
  });

  const defaultTarget = defaultCompany(contacts, NEW_COMPANY);
  const target = buyingFor ?? defaultTarget;
  let customerPart: { companyName?: string; customerId?: string } = {};
  if (target === NEW_COMPANY) {
    customerPart = { companyName };
  } else if (target) {
    customerPart = { customerId: target };
  }

  const checkout = useMutation({
    mutationFn: () =>
      api<{ url: string }>("POST", `/v1/store/${encodeURIComponent(slug)}/checkout`, {
        ...body,
        ...(instance ? { instance } : {}),
        ...(targetLicenseId ? { targetLicenseId } : {}),
        ...customerPart,
      }),
    onSuccess: (session) => {
      rememberInstance(slug, instance);
      leaveTo(session.url);
    },
  });

  const once = useSingleFlight();

  return (
    <>
      <title>{t`Buy ${catalog.product.name}`}</title>
      <div className="mb-6">
        <Link to="/$slug" params={{ slug }} className="text-link text-sm underline-offset-4 hover:underline">
          <Trans>Back to plans</Trans>
        </Link>
        <h1 className="mt-2 text-balance font-semibold text-[28px] leading-tight tracking-[-0.03em]">
          {catalog.product.name}
        </h1>
      </div>
      <div className="grid items-start gap-6 lg:grid-cols-[1fr_22rem]">
        <div className="flex flex-col gap-4">
          <PlanSection
            uid={uid}
            catalog={catalog}
            plan={plan}
            isCustom={isCustom}
            onPlan={(planSlug) => patch({ planSlug, instances: null, support: null, units: {} })}
            onCustom={() => patch({ planSlug: CUSTOM, support: null, units: {} })}
          />
          {isCustom && (
            <FeaturesSection catalog={catalog} features={state.features} onChange={(features) => patch({ features })} />
          )}
          <BillingSection
            uid={uid}
            catalog={catalog}
            allowed={selection.allowedBillings}
            billing={selection.billing}
            onChange={(billing) => patch({ billing })}
          />
          {plan?.kind !== "reseller" && (
            <InstancesSection
              uid={uid}
              catalog={catalog}
              plan={plan}
              instances={selection.instances}
              offline={state.offline}
              onInstances={(instances) => patch({ instances })}
              onOffline={(offline) => patch({ offline })}
            />
          )}
          {selection.addons.length > 0 && (
            <ExtrasSection
              uid={uid}
              catalog={catalog}
              addons={selection.addons}
              perpetual={selection.billing === "perpetual"}
              units={state.units}
              onChange={(units) => patch({ units })}
            />
          )}
          {selection.supportLevels.length > 1 && (
            <SupportSection
              uid={uid}
              catalog={catalog}
              included={selection.included}
              support={selection.support}
              onChange={(support) => patch({ support })}
            />
          )}
        </div>
        <aside className="flex flex-col gap-4 rounded-xl border bg-card p-5 lg:sticky lg:top-20">
          <h2 className="font-semibold text-base">
            <Trans>Summary</Trans>
          </h2>
          <QuoteSummary
            quote={quote}
            catalog={catalog}
            planName={plan?.name ?? t`Build your own`}
            instances={selection.instances}
            billing={selection.billing}
            isResale={plan?.kind === "reseller"}
            hasSelection={body !== null}
          />
          {email !== null && <SignedInAs email={email} />}
          {signedIn && (
            <CompanyPicker
              uid={uid}
              label={t`Buying for`}
              contacts={contacts}
              target={target}
              companyName={companyName}
              onTarget={setBuyingFor}
              onCompanyName={setCompanyName}
              error={checkout.error}
            />
          )}
          {instance && (
            <Notice tone="info">
              <Trans>This license will be for the instance that sent you here.</Trans>
            </Notice>
          )}
          {targetLicenseId && (
            <Notice tone="info">
              <Trans>This purchase upgrades your existing license. It keeps its key and its activations.</Trans>
            </Notice>
          )}
          {checkout.isError && <FormError error={checkout.error} />}
          {signedIn ? (
            <Button
              size="lg"
              isLoading={checkout.isPending}
              disabled={
                body === null || !quote.data || quote.isError || (target === NEW_COMPANY && companyName.trim() === "")
              }
              onClick={() => once(() => checkout.mutateAsync())}
            >
              <Trans>Continue to payment</Trans>
            </Button>
          ) : (
            <Link
              to="/sign-in"
              onClick={() => rememberReturn(`${window.location.pathname}${window.location.search}`)}
              className={buttonVariants({ size: "lg" })}
            >
              <Trans>Sign in to continue</Trans>
            </Link>
          )}
        </aside>
      </div>
    </>
  );
}

function forLicense(catalog: StoreCatalog, search: URLSearchParams): StoreCatalog {
  if (!search.has("license") && !search.has("instance")) {
    return catalog;
  }
  return { ...catalog, plans: catalog.plans.filter((plan) => plan.kind !== "reseller") };
}

export function Page() {
  const { slug } = useParams({ strict: false }) as { slug: string };
  const catalog = useQuery(catalogQuery(slug));
  const me = useQuery(meQuery);
  if (catalog.isError) {
    return <Unavailable error={catalog.error} />;
  }
  if (!catalog.data || me.isPending) {
    return <LoadingOrError error={null} />;
  }
  if (!catalog.data.checkoutEnabled && catalog.data.providerCheckoutEnabled) {
    const carried = Object.fromEntries(
      [...new URLSearchParams(window.location.search)].filter(([key]) => key === "license" || key === "instance"),
    );
    return <Navigate to="/$slug" params={{ slug }} search={carried} />;
  }
  if (!catalog.data.checkoutEnabled) {
    return <ClosedCheckout catalog={catalog.data} />;
  }
  if (me.data?.needsProfile) {
    return <Navigate to="/complete-account" />;
  }
  const shown = forLicense(catalog.data, new URLSearchParams(window.location.search));
  const canBuild = shown.calculator !== null && shown.calculator.features.length > 0;
  if (shown.plans.length === 0 && !canBuild) {
    return <NothingOnSale catalog={shown} />;
  }
  return <BuyForm catalog={shown} email={me.data?.email ?? null} contacts={me.data?.contacts ?? []} />;
}
