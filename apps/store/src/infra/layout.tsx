import { Trans, useLingui } from "@lingui/react/macro";
import { AppShell } from "@marquekey/ui/app-shell.tsx";
import { BrandLogo } from "@marquekey/ui/brand-logo.tsx";
import { Button, buttonVariants } from "@marquekey/ui/button.tsx";
import { SiteFooter } from "@marquekey/ui/site-footer.tsx";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, Outlet, useNavigate } from "@tanstack/react-router";
import { FlaskConical } from "lucide-react";
import { api } from "./api.ts";
import { isTestPath } from "./mode.ts";
import { brandQuery, meQuery } from "./queries.ts";
import { useSiteText } from "./texts.ts";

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
  const brand = useQuery(brandQuery).data;
  const name = brand?.name ?? "";
  const logoLight = brand?.assets.logoLight ?? null;
  return (
    <Link to="/" aria-label={t`Store home`} className="flex items-center gap-2">
      {brand && logoLight ? (
        <BrandLogo
          brand={{
            productName: name,
            hasLogo: true,
            assets: { logoLight, logoDark: brand.assets.logoDark ?? logoLight },
          }}
          className="h-7 w-auto"
          fallbackLabel={t`Store`}
        />
      ) : (
        <span>{name}</span>
      )}
    </Link>
  );
}

function Footer() {
  const footer = useSiteText("store.footer");
  const poweredBy = useQuery(brandQuery).data?.poweredBy;
  return <SiteFooter text={footer} poweredBy={poweredBy} />;
}

function Account() {
  const me = useQuery(meQuery).data;
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const signOut = useMutation({
    mutationFn: () => api("POST", "/v1/store/auth/logout"),
    onSuccess: async () => {
      queryClient.setQueryData(meQuery.queryKey, null);
      await navigate({ to: "/" });
    },
  });
  if (!me) {
    return (
      <Link to="/sign-in" className={buttonVariants({ variant: "outline", size: "sm" })}>
        <Trans>Sign in</Trans>
      </Link>
    );
  }
  return (
    <>
      <Link
        to="/licenses"
        className="rounded-md px-2 py-1.5 font-medium text-sm hover:bg-accent hover:text-accent-foreground"
      >
        <Trans>My licenses</Trans>
      </Link>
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
