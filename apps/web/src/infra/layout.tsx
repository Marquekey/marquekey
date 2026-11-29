import { Trans, useLingui } from "@lingui/react/macro";
import { i18n as activeI18n } from "@marquekey/i18n/browser";
import { isEnvironmentMode } from "@marquekey/platform/modes";
import { isSessionExpired } from "@marquekey/ui/api-error.ts";
import { AppShell } from "@marquekey/ui/app-shell.tsx";
import { Button } from "@marquekey/ui/button.tsx";
import { cn } from "@marquekey/ui/class-names.ts";
import { LogoMark } from "@marquekey/ui/logo-mark.tsx";
import { Menu } from "@marquekey/ui/menu.tsx";
import { type Mode, ModeSwitch } from "@marquekey/ui/mode-switch.tsx";
import { LoadingOrError } from "@marquekey/ui/page-state.tsx";
import { SkipLink } from "@marquekey/ui/skip-link.tsx";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { DefaultGlobalNotFound, Link, Navigate, Outlet, useLocation, useNavigate } from "@tanstack/react-router";
import { ChevronDown, Gem } from "lucide-react";
import { Fragment, type ReactNode, useEffect } from "react";
import { RecoveryKeyBanner } from "../backups/backups.banner.tsx";
import { capabilitiesQuery } from "../capabilities/capabilities.queries.ts";
import { environmentsQuery, switchableEnvironments } from "../enterprise/environments/environments.queries.ts";
import { OwnLicenseBanner } from "../license/license.banner.tsx";
import { NotificationBell } from "../notifications/notifications.bell.tsx";
import { permissionsQuery } from "../permissions/permissions.queries.ts";
import { StandingBanner } from "../shell/standing-banner.tsx";
import { VendorChoice, VendorSwitcher } from "../shell/vendor-switcher.tsx";
import { UpdateBanner } from "../updates/updates.banner.tsx";
import { api } from "./api.ts";
import { hasAccess, ruleAllows, type Subject, subjectOf, useOperationRules } from "./can.ts";
import { SecondFactorNotice } from "./live-writes.tsx";
import { applyLocaleOf, localesQuery } from "./locales.ts";
import { useMode } from "./mode.ts";
import { navActiveOf, pageStateOf, RESELLER_HOME } from "./nav.ts";
import { isPublicPathname, isVendorOnlyPathname, navFor, pageAccessOfPath } from "./pages.ts";
import { useSelectedProduct } from "./product.ts";
import { ProductSelect } from "./product-select.tsx";
import { ReauthProvider } from "./reauth.tsx";
import { SecondFactorGate, secondFactorsOf } from "./second-factor-gate.tsx";
import { currentVendorOf, type Me, MeContext, meQuery, useIsCloud } from "./session.ts";

const BRAND_NAME = "Marquekey";
const PROFILE_PATH = "/profile";

function Brand() {
  return (
    <>
      <LogoMark className="size-7" />
      {BRAND_NAME}
    </>
  );
}

function AuthFrame({ children }: { children: ReactNode }) {
  return (
    <div className="blueprint flex min-h-dvh flex-col bg-background text-foreground">
      <SkipLink />
      <header className="flex items-center px-4 py-5 sm:px-8">
        <span translate="no" className="flex items-center gap-2 font-[650] text-[1.05rem] tracking-[-0.02em]">
          <Brand />
        </span>
      </header>
      <main id="main" className="flex flex-1 items-start justify-center px-4 pt-6 pb-16 sm:pt-16">
        <div className="w-full max-w-sm">{children}</div>
      </main>
    </div>
  );
}

function useSignOut() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  return async function signOut() {
    await api("POST", "/v1/auth/sign-out", {}).catch(() => undefined);
    queryClient.clear();
    await navigate({ to: "/login" });
  };
}

function AccountMenu({ me }: { me: Me }) {
  const { t } = useLingui();
  const signOut = useSignOut();
  return (
    <Menu
      align="end"
      trigger={({ toggle, triggerProps }) => (
        <Button variant="ghost" size="sm" onClick={toggle} {...triggerProps} aria-label={t`Account of ${me.user.name}`}>
          <span className="max-w-20 truncate sm:max-w-32">{me.user.name}</span>
          <ChevronDown aria-hidden="true" />
        </Button>
      )}
    >
      {(close) => (
        <>
          <Link
            role="menuitem"
            to={PROFILE_PATH}
            onClick={close}
            className="flex h-9 items-center rounded-md px-3 text-sm outline-none hover:bg-accent focus-visible:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
          >
            <Trans>Profile and security</Trans>
          </Link>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              close();
              void signOut();
            }}
            className="flex h-9 w-full items-center rounded-md px-3 text-left text-sm outline-none hover:bg-accent focus-visible:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
          >
            <Trans>Sign out</Trans>
          </button>
        </>
      )}
    </Menu>
  );
}

function NoAccess({ title, text }: { title: string; text: string }) {
  return (
    <div className="mx-auto flex max-w-xl flex-col gap-2 py-16 text-center">
      <h1 className="font-semibold text-xl">{title}</h1>
      <p className="text-muted-foreground text-sm">{text}</p>
    </div>
  );
}

function ClosedPage({ state, mode }: { state: Exclude<ReturnType<typeof pageStateOf>, "open">; mode: Mode }) {
  const { t } = useLingui();
  if (state === "notFound") {
    return <DefaultGlobalNotFound />;
  }
  if (state === "operatorOnly") {
    return <NoAccess title={t`Only for the operator`} text={t`Only the operator of the instance opens this page.`} />;
  }
  return (
    <NoAccess
      title={t`Not available for your role`}
      text={t`Your role cannot open this page in ${mode} mode. Ask an owner or admin if you need it.`}
    />
  );
}

function NoMembership({ me }: { me: Me }) {
  const { t } = useLingui();
  const signOut = useSignOut();
  return (
    <AuthFrame>
      <NoAccess
        title={t`You are not a member of a vendor`}
        text={t`${me.user.email} has no access to a dashboard. Ask an owner or admin of the vendor to invite you.`}
      />
      <div className="flex justify-center">
        <Button variant="outline" onClick={() => void signOut()}>
          <Trans>Sign out</Trans>
        </Button>
      </div>
    </AuthFrame>
  );
}

function SignedIn({ me, pathname, subject }: { me: Me; pathname: string; subject: Subject }) {
  const { isReseller } = subject;
  const isMember = hasAccess(subject);
  const { t, i18n } = useLingui();
  const [mode, setMode] = useMode();
  const queryClient = useQueryClient();
  const locales = useQuery(localesQuery);
  const vendorId = currentVendorOf(me)?.id ?? "";
  const instanceDefault = locales.data?.default;
  const userLocale = me.user.locale;
  useEffect(() => {
    if (!instanceDefault) {
      return;
    }
    const before = activeI18n.locale;
    void applyLocaleOf(userLocale, instanceDefault).then(() => {
      if (activeI18n.locale !== before) {
        void queryClient.invalidateQueries();
      }
    });
  }, [userLocale, instanceDefault, queryClient]);
  const [selectedProduct] = useSelectedProduct(vendorId);
  const rules = useOperationRules();
  const environments = useQuery({ ...environmentsQuery(vendorId), enabled: isMember && !isReseller });
  const capabilities = useQuery({
    ...capabilitiesQuery,
    enabled: !isReseller && (isMember || me.user.isInstanceOperator),
  });
  const lockedCapabilities = new Set(
    capabilities.data?.items.filter((item) => item.status === "locked").map((item) => item.capability),
  );
  const offered = switchableEnvironments(environments.data ?? [], selectedProduct, mode);
  const environment = offered.find((row) => row.mode === mode);
  const isOrphanMode = isEnvironmentMode(mode) && environments.isSuccess && environment === undefined;
  useEffect(() => {
    if (isOrphanMode) {
      setMode("test");
    }
  }, [isOrphanMode, setMode]);
  const isGated =
    me.session.secondFactorAt === null &&
    pathname !== PROFILE_PATH &&
    !(me.session.isSecondFactorDeferred && mode === "test");
  const factors = { totp: me.user.twoFactorEnabled, passkey: me.user.hasPasskey };
  const isCloud = useIsCloud();
  const isOperator = me.user.isInstanceOperator;
  const items = navFor(subject, mode, isOperator, isCloud, selectedProduct, rules);
  const hasSecondFactor = me.session.secondFactorAt !== null;
  const notifies =
    me.user.isInstanceOperator ||
    ruleAllows(rules.get("notifications.getUnreadCount"), subject, mode, hasSecondFactor, selectedProduct);
  const page = pageAccessOfPath(pathname);
  const pageState = pageStateOf(page, { subject, mode, productId: selectedProduct, rules, isOperator, isCloud });
  let content: ReactNode = (
    <>
      {me.session.isSecondFactorDeferred && me.session.secondFactorAt === null && <SecondFactorNotice />}
      <Outlet key={mode} />
    </>
  );
  if (isGated) {
    content = <SecondFactorGate factors={factors} />;
  } else if (isReseller && pathname === "/") {
    content = <Navigate to={RESELLER_HOME} />;
  } else if (isReseller && isVendorOnlyPathname(pathname)) {
    content = (
      <NoAccess
        title={t`Not available for a reseller`}
        text={t`This page manages the vendor that sells through you. Your pages are in the menu.`}
      />
    );
  } else if (pageState !== "open") {
    content = <ClosedPage state={pageState} mode={mode} />;
  }
  return (
    <MeContext value={me}>
      <ReauthProvider>
        <AppShell
          dataMode={mode}
          banner={
            <>
              <div
                aria-hidden="true"
                className={cn("h-1 shrink-0", mode === "test" && "bg-test-mode", mode === "live" && "bg-live-mode")}
                {...(environment ? { style: { backgroundColor: environment.color } } : {})}
              />
              {me.user.isInstanceOperator && <RecoveryKeyBanner />}
              {me.user.isInstanceOperator && <UpdateBanner />}
              <OwnLicenseBanner />
              {!isReseller && <StandingBanner vendorId={vendorId} />}
            </>
          }
          brand={<Brand />}
          actions={
            <>
              {notifies && <NotificationBell />}
              <AccountMenu me={me} />
            </>
          }
          toolbar={
            <>
              <VendorSwitcher me={me} />
              {isMember && !isReseller && <ProductSelect vendorId={vendorId} />}
              <ModeSwitch mode={mode} onModeChange={setMode} environments={offered} className="ml-auto" />
            </>
          }
          nav={
            <nav
              aria-label={t`Main`}
              className="shrink-0 border-b px-2 py-2 [mask-image:linear-gradient(to_right,black_calc(100%-2.5rem),transparent)] md:w-60 md:border-r md:border-b-0 md:px-3 md:py-4 md:[mask-image:none]"
            >
              <ul className="flex gap-1 overflow-x-auto md:flex-col">
                {items.map((item, index) => {
                  const active = navActiveOf(
                    items.map((entry) => entry.path),
                    item.path,
                    pathname,
                  );
                  return (
                    <Fragment key={item.path}>
                      {!isReseller && item.section === "enterprise" && items[index - 1]?.section !== "enterprise" && (
                        <li
                          aria-hidden="true"
                          className="hidden px-3 pt-4 pb-1 font-medium text-muted-foreground text-xs uppercase tracking-wider md:block"
                        >
                          <Trans>Enterprise</Trans>
                        </li>
                      )}
                      <li>
                        <Link
                          to={item.path}
                          activeOptions={{ exact: active.exact }}
                          {...(active.exact ? { "aria-current": active.current ? ("page" as const) : undefined } : {})}
                          className="flex h-10 items-center gap-2.5 whitespace-nowrap rounded-md px-3 font-medium text-muted-foreground text-sm outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring aria-[current=page]:bg-accent aria-[current=page]:text-accent-foreground motion-reduce:transition-none pointer-coarse:h-11"
                        >
                          <item.icon aria-hidden="true" className="size-4 shrink-0" />
                          {i18n._(item.label)}
                          {item.capability && lockedCapabilities.has(item.capability) && (
                            <>
                              <Gem aria-hidden="true" className="ml-auto size-3.5 shrink-0 text-primary" />
                              <span className="sr-only">
                                <Trans>Enterprise, not in your license</Trans>
                              </span>
                            </>
                          )}
                        </Link>
                      </li>
                    </Fragment>
                  );
                })}
              </ul>
            </nav>
          }
        >
          {content}
        </AppShell>
      </ReauthProvider>
    </MeContext>
  );
}

function Private({ pathname }: { pathname: string }) {
  const me = useQuery(meQuery);
  const catalog = useQuery(permissionsQuery);
  if (me.error && isSessionExpired(me.error)) {
    return <Navigate to="/login" search={{ next: pathname }} />;
  }
  const pendingFactors = secondFactorsOf(me.error);
  if (pendingFactors) {
    return (
      <AuthFrame>
        <SecondFactorGate factors={pendingFactors} />
      </AuthFrame>
    );
  }
  if (!me.data || !catalog.data) {
    return (
      <AuthFrame>
        <LoadingOrError error={me.error ?? catalog.error} />
      </AuthFrame>
    );
  }
  if (me.data.vendors.length > 1 && !currentVendorOf(me.data)) {
    return (
      <AuthFrame>
        <VendorChoice me={me.data} />
      </AuthFrame>
    );
  }
  const subject = subjectOf(currentVendorOf(me.data));
  if (!hasAccess(subject) && !me.data.user.isInstanceOperator && pathname !== PROFILE_PATH) {
    return <NoMembership me={me.data} />;
  }
  return <SignedIn me={me.data} pathname={pathname} subject={subject} />;
}

export function Layout() {
  const { pathname } = useLocation();
  return (
    <>
      {isPublicPathname(pathname) ? (
        <AuthFrame>
          <Outlet />
        </AuthFrame>
      ) : (
        <Private pathname={pathname} />
      )}
    </>
  );
}
