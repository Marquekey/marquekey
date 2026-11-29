import { plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { Button } from "@marquekey/ui/button.tsx";
import { ConfirmButton } from "@marquekey/ui/confirm-dialog.tsx";
import { EmptyState } from "@marquekey/ui/empty-state.tsx";
import { FormError, Notice } from "@marquekey/ui/form.tsx";
import { formatDate } from "@marquekey/ui/format.ts";
import { Renewal, StatusBadge } from "@marquekey/ui/license-badges.tsx";
import { LoadingOrError } from "@marquekey/ui/page-state.tsx";
import { safeHref } from "@marquekey/ui/safe-href.ts";
import {
  type InfiniteData,
  type UseInfiniteQueryResult,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { KeyRound } from "lucide-react";
import { api, hasStatus } from "../infra/api.ts";
import { leaveTo } from "../infra/mode.ts";
import { formatMoney } from "../infra/money.ts";
import { licensesQuery, meQuery } from "../infra/queries.ts";
import { SignInRedirect } from "../infra/sign-in-redirect.tsx";

export const route = "/licenses";

interface SubscriptionView {
  status: string;
  currentPeriodEnd: string | null;
  cancelAtPeriodEnd: boolean;
  lastPaymentError: string | null;
}

interface LicenseRow {
  id: string;
  product: { name: string };
  planName: string;
  term: "fixed" | "subscription" | "perpetual" | "trial";
  status: "active" | "suspended" | "revoked";
  keyPrefix: string | null;
  maxActivations: number;
  contractEndsAt: string | null;
  supportLevel: string;
  subscription: SubscriptionView | null;
  supportSubscription: SubscriptionView | null;
  isManager: boolean;
  canManageBilling: boolean;
}

interface InvoiceRow {
  id: string;
  number: string | null;
  amount: number;
  currency: string;
  status: string | null;
  createdAt: string;
  hostedUrl: string | null;
}

function LicenseCard({ license }: { license: LicenseRow }) {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const send = useMutation({
    mutationFn: () => api("POST", `/v1/portal/licenses/${license.id}/send-key`),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["licenses"] }),
  });
  const billing = useMutation({
    mutationFn: () => api<{ url: string }>("POST", `/v1/portal/licenses/${license.id}/billing-portal`),
    onSuccess: (session) => leaveTo(session.url),
  });
  const failure = license.subscription?.lastPaymentError ?? license.supportSubscription?.lastPaymentError ?? null;
  return (
    <li className="flex flex-col gap-3 rounded-xl border bg-card p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <p className="font-semibold">{license.product.name}</p>
          <p className="text-muted-foreground text-sm">{license.planName}</p>
        </div>
        <StatusBadge license={license} />
      </div>
      <p className="text-muted-foreground text-sm">
        <Renewal license={license} /> · {plural(license.maxActivations, { one: "# instance", other: "# instances" })}
      </p>
      {license.keyPrefix && (
        <p className="text-muted-foreground text-sm">
          <Trans>
            Key <span className="font-mono">{license.keyPrefix}…</span>
          </Trans>
        </p>
      )}
      {failure && (
        <Notice tone="warning">
          <Trans>The last payment failed: {failure}</Trans>
        </Notice>
      )}
      {(license.isManager || license.canManageBilling) && (
        <div className="flex flex-wrap gap-2">
          {license.isManager && (
            <ConfirmButton
              variant="outline"
              size="sm"
              isLoading={send.isPending}
              title={t`Rotate and email a new key?`}
              description={
                <Trans>The previous key stops activating new instances. Instances already running keep working.</Trans>
              }
              confirmLabel={t`Rotate and email`}
              onConfirm={() => send.mutate()}
            >
              <Trans>Rotate and email a new key</Trans>
            </ConfirmButton>
          )}
          {license.canManageBilling && (
            <Button variant="outline" size="sm" isLoading={billing.isPending} onClick={() => billing.mutate()}>
              <Trans>Manage billing</Trans>
            </Button>
          )}
        </div>
      )}
      {send.isSuccess && (
        <Notice>
          <Trans>We sent a new license key to your email. The previous key no longer activates new instances.</Trans>
        </Notice>
      )}
      <FormError error={send.error ?? billing.error} />
    </li>
  );
}

function LicenseList({
  query,
}: {
  query: UseInfiniteQueryResult<InfiniteData<{ data: LicenseRow[]; nextCursor: string | null }>>;
}) {
  const { t } = useLingui();
  if (query.isPending) {
    return <LoadingOrError error={null} />;
  }
  if (query.isError && hasStatus(query.error, 404)) {
    return (
      <EmptyState
        icon={KeyRound}
        title={t`Your licenses are not available here yet`}
        description={<Trans>They will show up here soon. The license key was also sent to your email.</Trans>}
      />
    );
  }
  if (query.isError) {
    return <LoadingOrError error={query.error} />;
  }
  const licenses = query.data.pages.flatMap((page) => page.data);
  if (licenses.length === 0) {
    return (
      <EmptyState
        icon={KeyRound}
        title={t`No licenses yet`}
        description={<Trans>When you buy a plan, its license appears here.</Trans>}
        action={
          <Link to="/" className="text-link text-sm underline">
            <Trans>See the plans</Trans>
          </Link>
        }
      />
    );
  }
  return (
    <div className="flex flex-col gap-4">
      <ul className="grid gap-4 md:grid-cols-2">
        {licenses.map((license) => (
          <LicenseCard key={license.id} license={license} />
        ))}
      </ul>
      {query.hasNextPage && (
        <Button
          variant="outline"
          className="self-center"
          isLoading={query.isFetchingNextPage}
          onClick={() => query.fetchNextPage()}
        >
          <Trans>Show more</Trans>
        </Button>
      )}
    </div>
  );
}

export function Page() {
  const { t } = useLingui();
  const me = useQuery(meQuery);
  const signedIn = me.data !== null && me.data !== undefined;
  const licenses = useInfiniteQuery({ ...licensesQuery<LicenseRow>(), enabled: signedIn });
  const invoices = useQuery({
    queryKey: ["invoices"],
    queryFn: () => api<{ data: InvoiceRow[] }>("GET", "/v1/portal/invoices"),
    enabled: signedIn,
    retry: false,
  });
  if (me.isPending) {
    return <LoadingOrError error={null} />;
  }
  if (!signedIn) {
    return <SignInRedirect />;
  }
  return (
    <div className="flex flex-col gap-8">
      <title>{t`My licenses`}</title>
      <h1 className="font-semibold text-[28px] leading-tight tracking-[-0.03em]">
        <Trans>My licenses</Trans>
      </h1>
      <LicenseList query={licenses} />
      {invoices.data && invoices.data.data.length > 0 && (
        <section className="flex flex-col gap-3">
          <h2 className="font-semibold text-lg">
            <Trans>Invoices</Trans>
          </h2>
          <ul className="divide-y rounded-xl border bg-card">
            {invoices.data.data.map((invoice) => (
              <li key={invoice.id} className="flex flex-wrap items-center justify-between gap-2 px-5 py-3 text-sm">
                <span>
                  {formatDate(invoice.createdAt)}
                  {invoice.number && <span className="text-muted-foreground"> · {invoice.number}</span>}
                </span>
                <span className="tabular-nums">{formatMoney(invoice.amount, invoice.currency)}</span>
                {safeHref(invoice.hostedUrl) && (
                  <a href={safeHref(invoice.hostedUrl) as string} className="text-link underline" rel="noreferrer">
                    <Trans>View invoice</Trans>
                  </a>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
