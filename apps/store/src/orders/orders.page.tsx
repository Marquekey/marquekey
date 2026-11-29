import { Trans, useLingui } from "@lingui/react/macro";
import { buttonVariants } from "@marquekey/ui/button.tsx";
import { LoadingOrError } from "@marquekey/ui/page-state.tsx";
import { safeHref } from "@marquekey/ui/safe-href.ts";
import { useQuery } from "@tanstack/react-query";
import { Link, useParams } from "@tanstack/react-router";
import { CircleCheck, CircleX, Clock } from "lucide-react";
import { useEffect, useState } from "react";
import { api, hasStatus } from "../infra/api.ts";
import { formatMoney } from "../infra/money.ts";
import { catalogQuery, linksQuery, meQuery } from "../infra/queries.ts";
import { SignInRedirect } from "../infra/sign-in-redirect.tsx";
import type { StoreOrder } from "../infra/types.ts";
import { ContactLink, Unavailable } from "../infra/unavailable.tsx";
import { OrderActivation } from "./orders.activation.tsx";

export const route = "/$slug/orders/$orderId";

const POLL_MS = 2000;
const POLL_LIMIT_MS = 120_000;

function portalRootOf(portalUrl: string, slug: string): string {
  const product = `/${encodeURIComponent(slug)}`;
  const url = portalUrl.replace(/\/+$/, "");
  return url.endsWith(product) ? url.slice(0, -product.length) : url;
}

export function Page() {
  const { t } = useLingui();
  const { slug, orderId } = useParams({ strict: false }) as { slug: string; orderId: string };
  const me = useQuery(meQuery);
  const hasPortal = useQuery(catalogQuery(slug)).data?.portalEnabled === true;
  const portalUrl = useQuery(linksQuery(slug)).data?.portalUrl ?? null;
  const [timedOut, setTimedOut] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setTimedOut(true), POLL_LIMIT_MS);
    return () => clearTimeout(timer);
  }, []);
  const order = useQuery({
    queryKey: ["order", orderId],
    queryFn: () => api<StoreOrder>("GET", `/v1/store/orders/${encodeURIComponent(orderId)}`),
    enabled: me.data !== null && me.data !== undefined,
    retry: false,
    refetchInterval: (query) => (query.state.data?.status === "pending" && !timedOut ? POLL_MS : false),
  });
  if (me.isPending) {
    return <LoadingOrError error={null} />;
  }
  if (!me.data || hasStatus(order.error, 401)) {
    return <SignInRedirect />;
  }
  if (order.isError) {
    return <Unavailable error={order.error} />;
  }
  if (!order.data) {
    return <LoadingOrError error={null} />;
  }
  const { status, amount, currency } = order.data;
  const isResale = order.data.kind === "reseller";
  const resaleHref = portalUrl ? safeHref(`${portalRootOf(portalUrl, slug)}/resellers`) : null;
  const paid = formatMoney(amount, currency);
  const statusTexts: Record<string, string> = {
    pending: timedOut ? t`We have not received the payment yet` : t`Waiting for the payment`,
    paid: isResale ? t`You can resell this product` : t`Your license is ready`,
    mismatch: t`We are checking your order`,
    refunded: t`Your payment was refunded`,
  };
  const statusText = statusTexts[status] ?? t`The payment was not completed`;
  return (
    <div className="mx-auto flex max-w-xl flex-col gap-5 py-6">
      <title>{t`Your order`}</title>
      <p className="sr-only" role="status">
        {statusText}
      </p>
      {status === "pending" && !timedOut && (
        <>
          <Clock aria-hidden="true" className="size-8 text-ring" />
          <h1 className="font-semibold text-2xl tracking-[-0.02em]">
            <Trans>Waiting for the payment</Trans>
          </h1>
          <p className="text-muted-foreground text-sm">
            <Trans>This takes a few seconds. You can keep this page open.</Trans>
          </p>
        </>
      )}
      {status === "pending" && timedOut && (
        <>
          <Clock aria-hidden="true" className="size-8 text-warning" />
          <h1 className="font-semibold text-2xl tracking-[-0.02em]">
            <Trans>We have not received the payment yet</Trans>
          </h1>
          <p className="text-muted-foreground text-sm">
            <Trans>
              If you paid, your license will show in My licenses in a few minutes and its key arrives by email.
            </Trans>
          </p>
        </>
      )}
      {status === "paid" && order.data.kind === "reseller" && (
        <>
          <CircleCheck aria-hidden="true" className="size-8 text-success" />
          <h1 className="font-semibold text-2xl tracking-[-0.02em]">
            <Trans>You can resell this product</Trans>
          </h1>
          <p className="text-muted-foreground text-sm">
            <Trans>We received your payment of {paid}. The next steps are on their way to your email.</Trans>
          </p>
        </>
      )}
      {status === "paid" && order.data.kind !== "reseller" && (
        <>
          <CircleCheck aria-hidden="true" className="size-8 text-success" />
          <h1 className="font-semibold text-2xl tracking-[-0.02em]">
            <Trans>Your license is ready</Trans>
          </h1>
          <p className="text-muted-foreground text-sm">
            <Trans>We received your payment of {paid}. The license key is on its way to your email.</Trans>
          </p>
          {hasPortal ? <OrderActivation order={order.data} slug={slug} /> : null}
        </>
      )}
      {status === "mismatch" && (
        <>
          <Clock aria-hidden="true" className="size-8 text-warning" />
          <h1 className="font-semibold text-2xl tracking-[-0.02em]">
            <Trans>We are checking your order</Trans>
          </h1>
          <p className="text-muted-foreground text-sm">
            <Trans>We received your payment and need to review the order. We will contact you by email.</Trans>
          </p>
          <ContactLink />
        </>
      )}
      {status === "refunded" && (
        <>
          <CircleX aria-hidden="true" className="size-8 text-warning" />
          <h1 className="font-semibold text-2xl tracking-[-0.02em]">
            <Trans>Your payment was refunded</Trans>
          </h1>
          <p className="text-muted-foreground text-sm">
            <Trans>The amount of this order went back to your payment method.</Trans>
          </p>
          <Link to="/$slug" params={{ slug }} className={buttonVariants({ variant: "outline" })}>
            <Trans>Back to plans</Trans>
          </Link>
        </>
      )}
      {!["pending", "paid", "mismatch", "refunded"].includes(status) && (
        <>
          <CircleX aria-hidden="true" className="size-8 text-destructive" />
          <h1 className="font-semibold text-2xl tracking-[-0.02em]">
            <Trans>The payment was not completed</Trans>
          </h1>
          <p className="text-muted-foreground text-sm">
            <Trans>Nothing was charged for this order.</Trans>
          </p>
          <Link to="/$slug" params={{ slug }} className={buttonVariants({ variant: "outline" })}>
            <Trans>Back to plans</Trans>
          </Link>
        </>
      )}
      {status === "paid" && isResale && resaleHref && (
        <a href={resaleHref} className={buttonVariants({ className: "w-fit" })}>
          <Trans>Go to your resale page</Trans>
        </a>
      )}
      {!isResale && (status === "paid" || timedOut) && (
        <Link to="/licenses" className={buttonVariants({ className: "w-fit" })}>
          <Trans>Go to My licenses</Trans>
        </Link>
      )}
    </div>
  );
}
