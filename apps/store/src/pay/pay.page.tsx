import { Trans, useLingui } from "@lingui/react/macro";
import { Button } from "@marquekey/ui/button.tsx";
import { EmptyState } from "@marquekey/ui/empty-state.tsx";
import { FormError, Notice } from "@marquekey/ui/form.tsx";
import { formatDate, formatNumber } from "@marquekey/ui/format.ts";
import { LoadingOrError } from "@marquekey/ui/page-state.tsx";
import { useSingleFlight } from "@marquekey/ui/single-flight.ts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useParams } from "@tanstack/react-router";
import { CircleCheck, Link2Off, LockKeyhole } from "lucide-react";
import { api, hasCode, hasStatus } from "../infra/api.ts";
import { BILLING_LABELS } from "../infra/intervals.ts";
import { leaveTo } from "../infra/mode.ts";
import { formatMoney } from "../infra/money.ts";
import { meQuery } from "../infra/queries.ts";
import { rememberReturn } from "../infra/return-to.ts";
import type { PaymentLinkView } from "../infra/types.ts";
import { ContactLink } from "../infra/unavailable.tsx";

export const route = "/pay/$token";

const payQuery = (token: string) => ({
  queryKey: ["payment-link", token],
  queryFn: () => api<PaymentLinkView>("GET", `/v1/store/pay/${encodeURIComponent(token)}`),
  retry: false,
});

function isClosed(error: unknown): boolean {
  return (
    hasStatus(error, 401) ||
    hasStatus(error, 404) ||
    hasCode(error, "payment_links_disabled") ||
    hasCode(error, "store_not_configured")
  );
}

function Closed() {
  const { t } = useLingui();
  return (
    <EmptyState
      isPageTitle
      icon={Link2Off}
      title={t`This link is no longer available`}
      description={<Trans>It expired, was canceled or replaced by a newer one. Contact us for a new link.</Trans>}
      action={<ContactLink />}
    />
  );
}

function Terms({ view }: { view: PaymentLinkView }) {
  const { t, i18n } = useLingui();
  const quote = view.quote;
  const billing = quote.interval === null ? i18n._(BILLING_LABELS.perpetual) : i18n._(BILLING_LABELS[quote.interval]);
  const coverage = {
    subscription: t`${billing}, renews until you cancel`,
    fixed: t`${billing}, paid once for the period`,
    perpetual: t`One payment, no expiry`,
  }[quote.term];
  return (
    <dl className="grid gap-x-6 gap-y-3 text-sm sm:grid-cols-[auto_1fr]">
      {quote.planName !== "" && (
        <>
          <dt className="text-muted-foreground">
            <Trans>Plan</Trans>
          </dt>
          <dd>{quote.planName}</dd>
        </>
      )}
      <dt className="text-muted-foreground">
        <Trans>Billing</Trans>
      </dt>
      <dd>{coverage}</dd>
      {quote.maxActivations !== null && (
        <>
          <dt className="text-muted-foreground">
            <Trans>Instances</Trans>
          </dt>
          <dd className="tabular-nums">{formatNumber(quote.maxActivations)}</dd>
        </>
      )}
      {quote.isRenewal && (
        <>
          <dt className="text-muted-foreground">
            <Trans>License</Trans>
          </dt>
          <dd>
            <Trans>Renews your current license</Trans>
          </dd>
        </>
      )}
      <dt className="text-muted-foreground">
        <Trans>Link valid until</Trans>
      </dt>
      <dd>{formatDate(view.expiresAt)}</dd>
    </dl>
  );
}

function Action({ token, view }: { token: string; view: PaymentLinkView }) {
  const { t } = useLingui();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const amount = formatMoney(view.quote.amount, view.quote.currency);
  const pay = useMutation({
    mutationFn: () =>
      api<{ status: "checkout" | "paid"; url?: string }>("POST", `/v1/store/pay/${encodeURIComponent(token)}`),
    onSuccess: async (result) => {
      if (result.status === "checkout" && result.url) {
        leaveTo(result.url);
        return;
      }
      await queryClient.invalidateQueries({ queryKey: ["payment-link", token] });
    },
  });
  const once = useSingleFlight();
  const signOut = useMutation({
    mutationFn: () => api("POST", "/v1/store/auth/logout"),
    onSuccess: () => {
      queryClient.setQueryData(meQuery.queryKey, null);
      rememberReturn(window.location.pathname);
      return navigate({ to: "/sign-in" });
    },
  });
  if (view.status === "paid") {
    return (
      <Notice>
        <span className="flex items-center gap-2">
          <CircleCheck aria-hidden="true" className="size-4 shrink-0 text-success" />
          <Trans>Already paid. The license key goes to the email this link was sent to.</Trans>
        </span>
      </Notice>
    );
  }
  if (!view.isSignedIn) {
    return (
      <div className="flex flex-col gap-3">
        <p className="text-muted-foreground text-sm">
          <Trans>
            This link was sent to <span translate="no">{view.recipient}</span>. Sign in with that address to pay.
          </Trans>
        </p>
        <Button
          size="lg"
          className="w-full sm:w-fit"
          onClick={() => {
            rememberReturn(window.location.pathname);
            void navigate({ to: "/sign-in" });
          }}
        >
          <LockKeyhole aria-hidden="true" className="size-4" />
          <Trans>Sign in to pay</Trans>
        </Button>
      </div>
    );
  }
  if (view.isRecipient === false) {
    return (
      <div className="flex flex-col gap-3">
        <p className="text-sm">
          <Trans>
            This link was sent to <span translate="no">{view.recipient}</span>, not to the address you signed in with.
          </Trans>
        </p>
        <Button
          variant="outline"
          size="lg"
          className="w-full sm:w-fit"
          isLoading={signOut.isPending}
          onClick={() => signOut.mutate()}
        >
          <Trans>Sign in with another address</Trans>
        </Button>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-3">
      {pay.isError && (
        <FormError error={isClosed(pay.error) ? new Error(t`This link is no longer available.`) : pay.error} />
      )}
      <Button
        size="lg"
        className="w-full sm:w-fit"
        isLoading={pay.isPending}
        onClick={() => once(() => pay.mutateAsync())}
      >
        <Trans>Pay {amount}</Trans>
      </Button>
      <p className="text-muted-foreground text-xs">
        <Trans>You finish the payment on a secure checkout page and come back here.</Trans>
      </p>
    </div>
  );
}

export function Page() {
  const { t } = useLingui();
  const { token } = useParams({ strict: false }) as { token: string };
  const view = useQuery(payQuery(token));
  if (view.isError) {
    return isClosed(view.error) ? <Closed /> : <LoadingOrError error={view.error} />;
  }
  if (!view.data) {
    return <LoadingOrError error={null} />;
  }
  const data = view.data;
  const quote = data.quote;
  return (
    <article className="mx-auto flex max-w-xl flex-col gap-8 py-8">
      <title>{t`Payment for ${data.product.name}`}</title>
      <header className="flex flex-col gap-2">
        <p className="text-muted-foreground text-sm">
          <Trans>
            Quote for <span className="text-foreground">{data.customerName}</span>
          </Trans>
        </p>
        <h1 className="font-semibold text-2xl tracking-[-0.02em]">{data.product.name}</h1>
      </header>
      <section aria-label={t`Amount`} className="flex flex-col gap-1 border-y py-6">
        <p className="font-semibold text-4xl tabular-nums tracking-[-0.03em]">
          {formatMoney(quote.amount, quote.currency)}
        </p>
        {quote.description && <p className="max-w-prose text-muted-foreground text-sm">{quote.description}</p>}
      </section>
      <Terms view={data} />
      <div aria-live="polite">
        <Action token={token} view={data} />
      </div>
    </article>
  );
}
