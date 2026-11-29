import { plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { Button, buttonVariants } from "@marquekey/ui/button.tsx";
import { EmptyState } from "@marquekey/ui/empty-state.tsx";
import { FormError, Notice } from "@marquekey/ui/form.tsx";
import { formatDate } from "@marquekey/ui/format.ts";
import { LoadingOrError } from "@marquekey/ui/page-state.tsx";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link, Navigate, useParams } from "@tanstack/react-router";
import { Ban, CircleCheck, Clock } from "lucide-react";
import { useId, useState } from "react";
import { api, hasCode } from "../infra/api.ts";
import { defaultCompany } from "../infra/companies.ts";
import { CompanyPicker, NEW_COMPANY } from "../infra/company-picker.tsx";
import { catalogQuery, meQuery } from "../infra/queries.ts";
import { rememberReturn } from "../infra/return-to.ts";
import type { StoreAccount, StoreCatalog } from "../infra/types.ts";
import { ContactSalesLink, Unavailable } from "../infra/unavailable.tsx";
import { forgetTrialRequest, returnLink, takeTrialRequest } from "./trials.request.ts";

export const route = "/$slug/trial";

interface TrialOffer {
  available: boolean;
  days: number | null;
}

interface StartedTrial {
  trialId: string;
  licenseId: string;
  endsAt: string;
  returnUrl: string | null;
}

interface TrialRequestLookup {
  returnHost: string;
  hasEmail: boolean;
}

export const lookupQuery = (slug: string, id: string) => ({
  queryKey: ["trial-request", slug, id],
  queryFn: async () => {
    try {
      return await api<TrialRequestLookup>("POST", `/v1/store/${encodeURIComponent(slug)}/trial-requests/lookup`, {
        id,
      });
    } catch (error) {
      if (hasCode(error, "trial_request_not_found")) {
        forgetTrialRequest(slug);
      }
      throw error;
    }
  },
  staleTime: Number.POSITIVE_INFINITY,
  retry: false,
  retryOnMount: false,
});

const offerQuery = (slug: string) => ({
  queryKey: ["trial-offer", slug],
  queryFn: () => api<TrialOffer>("GET", `/v1/public/products/${encodeURIComponent(slug)}/trial`),
  staleTime: 60_000,
  retry: false,
});

function Closed() {
  const { t } = useLingui();
  return (
    <EmptyState
      icon={Ban}
      isPageTitle
      title={t`Trials are not available`}
      description={<Trans>This product does not offer a trial right now.</Trans>}
    />
  );
}

function RequestExpired() {
  const { t } = useLingui();
  return (
    <EmptyState
      icon={Clock}
      isPageTitle
      title={t`This link is no longer valid`}
      description={<Trans>It expired or was already used. Request the trial again from the product.</Trans>}
    />
  );
}

function Ready({ trial }: { trial: StartedTrial }) {
  const back = returnLink(trial.returnUrl);
  return (
    <div className="flex flex-col gap-4">
      <h1 className="flex items-center gap-2 font-semibold text-[28px] leading-tight tracking-[-0.03em]">
        <CircleCheck aria-hidden="true" className="size-6 shrink-0 text-success" />
        <Trans>Your trial is ready</Trans>
      </h1>
      <p className="text-muted-foreground text-sm">
        <Trans>It runs until {formatDate(trial.endsAt)}. We sent the license key to your email.</Trans>
      </p>
      {back ? (
        <a href={back.href} rel="noreferrer" className={buttonVariants({ size: "lg", className: "w-full sm:w-fit" })}>
          <Trans>
            Back to <span translate="no">{back.host}</span>
          </Trans>
        </a>
      ) : (
        <Link to="/licenses" className={buttonVariants({ size: "lg", className: "w-full sm:w-fit" })}>
          <Trans>Go to my licenses</Trans>
        </Link>
      )}
    </div>
  );
}

function Rejected({ error, catalog }: { error: unknown; catalog: StoreCatalog }) {
  if (hasCode(error, "trial_used")) {
    return (
      <div className="flex flex-col gap-3">
        <Notice tone="info">
          <Trans>This account, company or instance already had a trial of this product.</Trans>
        </Notice>
        <ContactSalesLink catalog={catalog} />
      </div>
    );
  }
  if (hasCode(error, "trial_rate_limited")) {
    return (
      <Notice tone="info">
        <Trans>Too many attempts. Wait a few minutes and try again.</Trans>
      </Notice>
    );
  }
  return <FormError error={error} />;
}

function TrialForm({
  catalog,
  account,
  days,
  requestId,
  returnHost,
  onExpired,
}: {
  catalog: StoreCatalog;
  account: StoreAccount | null;
  days: number;
  requestId: string | null;
  returnHost: string | null;
  onExpired: () => void;
}) {
  const { t } = useLingui();
  const uid = useId();
  const slug = catalog.product.slug;
  const [choice, setChoice] = useState<string | null>(null);
  const [companyName, setCompanyName] = useState("");
  const target = choice ?? (account ? defaultCompany(account.contacts, NEW_COMPANY) : null);
  const start = useMutation({
    mutationFn: () =>
      api<StartedTrial>("POST", `/v1/store/${encodeURIComponent(slug)}/trials`, {
        ...(requestId ? { requestId } : {}),
        ...(target === NEW_COMPANY ? { companyName } : {}),
        ...(target && target !== NEW_COMPANY ? { customerId: target } : {}),
      }),
    onSuccess: () => forgetTrialRequest(slug),
    onError: (error) => {
      if (hasCode(error, "trial_request_not_found")) {
        forgetTrialRequest(slug);
        onExpired();
      } else if (hasCode(error, "trial_used")) {
        forgetTrialRequest(slug);
      }
    },
  });
  if (start.data) {
    return <Ready trial={start.data} />;
  }
  const product = catalog.product.name;
  const length = plural(days, { one: "# day", other: "# days" });
  return (
    <div className="flex flex-col gap-5">
      <div>
        <h1 className="text-balance font-semibold text-[28px] leading-tight tracking-[-0.03em]">
          <Trans>
            Try {product} for {length}
          </Trans>
        </h1>
        <p className="mt-2 text-muted-foreground text-sm">
          {returnHost ? (
            <Trans>
              The trial is for the instance at <span translate="no">{returnHost}</span>. It turns on there by itself
              once you start it.
            </Trans>
          ) : (
            <Trans>You get a license key by email to activate the product.</Trans>
          )}
        </p>
      </div>
      {account && (
        <CompanyPicker
          uid={uid}
          label={t`Trial for`}
          contacts={account.contacts}
          target={target}
          companyName={companyName}
          onTarget={setChoice}
          onCompanyName={setCompanyName}
          error={start.error}
        />
      )}
      {start.isError && <Rejected error={start.error} catalog={catalog} />}
      {account ? (
        <Button
          size="lg"
          className="w-full sm:w-fit"
          isLoading={start.isPending}
          disabled={target === NEW_COMPANY && companyName.trim() === ""}
          onClick={() => start.mutate()}
        >
          <Trans>Start trial</Trans>
        </Button>
      ) : (
        <Link
          to="/sign-in"
          onClick={() => rememberReturn(window.location.pathname)}
          className={buttonVariants({ size: "lg", className: "w-full sm:w-fit" })}
        >
          <Trans>Sign in to start the trial</Trans>
        </Link>
      )}
      {account && (
        <p className="text-muted-foreground text-xs">
          <Trans>
            Starting as <span translate="no">{account.email}</span>
          </Trans>
        </p>
      )}
    </div>
  );
}

export function Page() {
  const { slug } = useParams({ strict: false }) as { slug: string };
  const [requestId] = useState(() => takeTrialRequest(slug));
  const [expired, setExpired] = useState(false);
  const catalog = useQuery(catalogQuery(slug));
  const offer = useQuery(offerQuery(slug));
  const me = useQuery(meQuery);
  const lookup = useQuery({ ...lookupQuery(slug, requestId ?? ""), enabled: requestId !== null });
  if (catalog.isError) {
    return <Unavailable error={catalog.error} />;
  }
  const lookupMissing = hasCode(lookup.error, "trial_request_not_found");
  if (!catalog.data || !offer.data || me.isPending || (requestId !== null && lookup.isPending && !lookup.isError)) {
    return <LoadingOrError error={offer.error ?? me.error} />;
  }
  if (!offer.data.available || offer.data.days === null) {
    return <Closed />;
  }
  if (requestId !== null && lookup.isError && !lookupMissing) {
    return <LoadingOrError error={lookup.error} />;
  }
  if (expired || lookupMissing) {
    return (
      <div className="mx-auto max-w-xl py-6">
        <meta name="referrer" content="no-referrer" />
        <RequestExpired />
      </div>
    );
  }
  if (me.data?.needsProfile) {
    return <Navigate to="/complete-account" />;
  }
  return (
    <div className="mx-auto max-w-xl py-6">
      <title>{catalog.data.product.name}</title>
      <meta name="referrer" content="no-referrer" />
      <TrialForm
        catalog={catalog.data}
        account={me.data ?? null}
        days={offer.data.days}
        requestId={requestId}
        returnHost={lookup.data?.returnHost ?? null}
        onExpired={() => setExpired(true)}
      />
    </div>
  );
}
