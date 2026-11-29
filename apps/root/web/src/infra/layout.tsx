import { Trans, useLingui } from "@lingui/react/macro";
import { ApiError, sendJson as api } from "@marquekey/ui/api-error.ts";
import { AppShell } from "@marquekey/ui/app-shell.tsx";
import { Button } from "@marquekey/ui/button.tsx";
import { cn } from "@marquekey/ui/class-names.ts";
import { Field, FormError, Input } from "@marquekey/ui/form.tsx";
import { LoadingOrError } from "@marquekey/ui/page-state.tsx";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, Outlet, useLocation } from "@tanstack/react-router";
import { HardDrive } from "lucide-react";
import { useId, useState } from "react";
import { navPages } from "./pages.ts";
import { sessionQuery, setupQuery } from "./queries.ts";

const PASSWORD_MIN_LENGTH = 12;
const BRAND_NAME = "marquekey-root";

function Brand() {
  return (
    <>
      <HardDrive aria-hidden="true" className="size-5" />
      {BRAND_NAME}
    </>
  );
}

function OwnerForm({ isSetup }: { isSetup: boolean }) {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const emailId = useId();
  const passwordId = useId();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const submit = useMutation({
    mutationFn: () => api("POST", isSetup ? "/v1/setup" : "/v1/sessions", { email, password }),
    onSuccess: () => queryClient.invalidateQueries(),
  });
  return (
    <AppShell brand={<Brand />}>
      <div className="mx-auto flex w-full max-w-sm flex-col gap-4">
        <title>{isSetup ? t`Set up the root app` : t`Sign in to the root app`}</title>
        <h1 className="text-balance font-semibold text-xl">
          {isSetup ? <Trans>Set up the root app</Trans> : <Trans>Sign in to the root app</Trans>}
        </h1>
        <p className="text-pretty text-muted-foreground text-sm">
          {isSetup ? (
            <Trans>Create the only account of this root app. It runs on this computer and answers only on it.</Trans>
          ) : (
            <Trans>The root app signs certificates and revocation lists with the roots you import.</Trans>
          )}
        </p>
        <form
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            submit.mutate();
          }}
        >
          <Field label={t`Email`} htmlFor={emailId}>
            <Input
              id={emailId}
              type="email"
              required
              autoComplete="username"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
            />
          </Field>
          <Field
            label={t`Password`}
            htmlFor={passwordId}
            hint={isSetup ? t`At least ${PASSWORD_MIN_LENGTH} characters.` : undefined}
          >
            <Input
              id={passwordId}
              type="password"
              required
              minLength={PASSWORD_MIN_LENGTH}
              autoComplete={isSetup ? "new-password" : "current-password"}
              value={password}
              onChange={(event) => setPassword(event.target.value)}
            />
          </Field>
          <FormError error={submit.error} />
          <Button type="submit" isLoading={submit.isPending}>
            {isSetup ? <Trans>Create the account</Trans> : <Trans>Sign in</Trans>}
          </Button>
        </form>
      </div>
    </AppShell>
  );
}

function Nav() {
  const { t, i18n } = useLingui();
  const { pathname } = useLocation();
  return (
    <nav aria-label={t`Root app`} className="flex flex-wrap gap-1">
      {navPages.map((page) => {
        const isCurrent = pathname === page.path || pathname.startsWith(`${page.path}/`);
        return (
          <Link
            key={page.path}
            to={page.path}
            aria-current={isCurrent ? "page" : undefined}
            className={cn(
              "rounded-md px-3 py-1.5 text-sm hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring",
              isCurrent ? "bg-muted font-medium" : "text-muted-foreground",
            )}
          >
            {i18n._(page.label)}
          </Link>
        );
      })}
    </nav>
  );
}

export function Layout() {
  const queryClient = useQueryClient();
  const setup = useQuery(setupQuery);
  const session = useQuery({ ...sessionQuery, enabled: setup.data?.isComplete === true });
  const signOut = useMutation({
    mutationFn: () => api("DELETE", "/v1/sessions/current"),
    onSettled: () => queryClient.invalidateQueries(),
  });
  if (!setup.data) {
    return <LoadingOrError error={setup.error} />;
  }
  if (!setup.data.isComplete) {
    return <OwnerForm isSetup />;
  }
  if (session.error instanceof ApiError && session.error.status === 401) {
    return <OwnerForm isSetup={false} />;
  }
  if (!session.data) {
    return <LoadingOrError error={session.error} />;
  }
  return (
    <AppShell
      brand={<Brand />}
      toolbar={<Nav />}
      actions={
        <Button variant="ghost" size="sm" isLoading={signOut.isPending} onClick={() => signOut.mutate()}>
          <Trans>Sign out</Trans>
        </Button>
      }
    >
      <Outlet />
    </AppShell>
  );
}
