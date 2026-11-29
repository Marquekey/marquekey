import { Trans, useLingui } from "@lingui/react/macro";
import { EmptyState } from "@marquekey/ui/empty-state.tsx";
import { formatDate } from "@marquekey/ui/format.ts";
import { PageHeader } from "@marquekey/ui/page-header.tsx";
import { LoadingOrError } from "@marquekey/ui/page-state.tsx";
import { safeHref } from "@marquekey/ui/safe-href.ts";
import { useQuery } from "@tanstack/react-query";
import { Receipt } from "lucide-react";
import { formatMoney } from "../infra/money.ts";
import { invoicesQuery } from "../infra/queries.ts";
import { SignedIn } from "../infra/session.tsx";
import { Unavailable } from "../infra/unavailable.tsx";

export const route = "/invoices";

function InvoiceList() {
  const { t } = useLingui();
  const query = useQuery(invoicesQuery);
  if (query.isPending) {
    return <LoadingOrError error={null} />;
  }
  if (query.isError) {
    return <Unavailable error={query.error} />;
  }
  if (query.data.data.length === 0) {
    return (
      <EmptyState
        icon={Receipt}
        title={t`No invoices yet`}
        description={<Trans>Invoices for your payments show up here.</Trans>}
      />
    );
  }
  return (
    <ul className="divide-y rounded-xl border bg-card">
      {query.data.data.map((invoice) => {
        const hosted = safeHref(invoice.hostedUrl);
        const pdf = safeHref(invoice.pdfUrl);
        return (
          <li
            key={invoice.id}
            className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-5 py-3 text-sm"
          >
            <span>
              {formatDate(invoice.createdAt)}
              {invoice.number && (
                <span className="text-muted-foreground" translate="no">
                  {" "}
                  · {invoice.number}
                </span>
              )}
            </span>
            <span className="tabular-nums">{formatMoney(invoice.amount, invoice.currency)}</span>
            <span className="flex gap-3">
              {hosted && (
                <a href={hosted} className="text-link underline" rel="noreferrer">
                  <Trans>View invoice</Trans>
                </a>
              )}
              {pdf && (
                <a href={pdf} className="text-link underline" rel="noreferrer">
                  <Trans>PDF</Trans>
                </a>
              )}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

export function Page() {
  const { t } = useLingui();
  return (
    <SignedIn>
      {() => (
        <>
          <title>{t`Invoices`}</title>
          <PageHeader
            icon={Receipt}
            title={t`Invoices`}
            description={t`Your payments, straight from the billing system.`}
          />
          <InvoiceList />
        </>
      )}
    </SignedIn>
  );
}
