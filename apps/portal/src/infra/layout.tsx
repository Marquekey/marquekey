import { Trans, useLingui } from "@lingui/react/macro";
import { AppShell } from "@marquekey/ui/app-shell.tsx";
import { BrandLogo } from "@marquekey/ui/brand-logo.tsx";
import { Button, buttonVariants } from "@marquekey/ui/button.tsx";
import { cn } from "@marquekey/ui/class-names.ts";
import { SiteFooter } from "@marquekey/ui/site-footer.tsx";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, Outlet, useLocation, useNavigate } from "@tanstack/react-router";
import { FlaskConical } from "lucide-react";
import { api } from "./api.ts";
import { isTestPath } from "./mode.ts";
import { meQuery, portalResellersQuery } from "./queries.ts";
import { useBrand, useSiteText } from "./texts.ts";

function TestBand() {
  return (
    <div
      role="status"
      className="flex items-center justify-center gap-2 bg-test-mode px-4 py-1.5 text-center font-medium text-sm text-test-mode-foreground"
    >
      <FlaskConical aria-hidden="true" className="size-4 shrink-0" />
      <Trans>Test mode: no real charges</Trans>
    </div>
  );
}

function BrandHeader() {
  const { t } = useLingui();
  const brand = useBrand().data;
  const name = brand?.name ?? "";
  const logoLight = brand?.assets.logoLight ?? null;
  return (
    <Link to="/" aria-label={t`Portal home`} className="flex items-center gap-2">
      {brand && logoLight ? (
        <BrandLogo
          brand={{
            productName: name,
            hasLogo: true,
            assets: { logoLight, logoDark: brand.assets.logoDark ?? logoLight },
          }}
          className="h-7 w-auto"
          fallbackLabel={t`Portal`}
        />
      ) : (
        <span>{name}</span>
      )}
    </Link>
  );
}

function Footer() {
  const footer = useSiteText("portal.footer");
  const poweredBy = useBrand().data?.poweredBy;
  return <SiteFooter text={footer} poweredBy={poweredBy} />;
}

const NAV_LINK = "rounded-md px-2 py-1.5 font-medium text-sm hover:bg-accent hover:text-accent-foreground";

function Account() {
  const { t } = useLingui();
  const me = useQuery(meQuery).data;
  const resellers = useQuery({ ...portalResellersQuery, enabled: Boolean(me) });
  const hasResale = (resellers.data?.data.length ?? 0) > 0;
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const location = useLocation();
  const signOut = useMutation({
    mutationFn: () => api("POST", "/v1/store/auth/logout"),
    onSuccess: async () => {
      queryClient.clear();
      await navigate({ to: "/sign-in" });
    },
  });
  if (!me) {
    return (
      <Link to="/sign-in" className={buttonVariants({ variant: "outline", size: "sm" })}>
        <Trans>Sign in</Trans>
      </Link>
    );
  }
  const onInvoices = location.pathname.endsWith("/invoices");
  const onResale = location.pathname.endsWith("/resellers");
  return (
    <>
      <nav aria-label={t`Portal sections`} className="flex items-center gap-1">
        <Link to="/" className={cn(NAV_LINK, !onInvoices && !onResale && "bg-accent")}>
          <Trans>Licenses</Trans>
        </Link>
        <Link to="/invoices" className={cn(NAV_LINK, onInvoices && "bg-accent")}>
          <Trans>Invoices</Trans>
        </Link>
        {hasResale && (
          <Link to="/resellers" className={cn(NAV_LINK, onResale && "bg-accent")}>
            <Trans>Resale</Trans>
          </Link>
        )}
      </nav>
      <span className="inline-block max-w-32 truncate text-muted-foreground text-sm sm:max-w-40" translate="no">
        {me.email}
      </span>
      <Button variant="ghost" size="sm" isLoading={signOut.isPending} onClick={() => signOut.mutate()}>
        <Trans>Sign out</Trans>
      </Button>
    </>
  );
}

export function Layout() {
  const isTest = isTestPath(window.location.pathname);
  return (
    <AppShell
      brand={<BrandHeader />}
      actions={<Account />}
      banner={isTest ? <TestBand /> : undefined}
      dataMode={isTest ? "test" : undefined}
    >
      <Outlet />
      <Footer />
    </AppShell>
  );
}
