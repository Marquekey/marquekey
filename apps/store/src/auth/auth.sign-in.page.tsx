import { Trans, useLingui } from "@lingui/react/macro";
import { Button } from "@marquekey/ui/button.tsx";
import { Field, FormError, Input, Notice } from "@marquekey/ui/form.tsx";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { api, hasCode } from "../infra/api.ts";
import { apiRoot, storeBasepath } from "../infra/mode.ts";
import { meQuery } from "../infra/queries.ts";
import type { StoreAccount } from "../infra/types.ts";
import { continueAfterSignIn, continueAfterSocialSignIn, continueWhenSignedInElsewhere } from "./auth.continue.ts";

export const route = "/sign-in";

function readToken(): string | null {
  return new URLSearchParams(window.location.hash.slice(1)).get("token");
}

function readQuery() {
  const query = new URLSearchParams(window.location.search);
  return { socialError: query.get("error"), socialDone: query.get("signed-in") === "1" };
}

function useSocialErrorText(code: string | null): string | null {
  const { t } = useLingui();
  if (code === null) {
    return null;
  }
  switch (code) {
    case "invalid_token":
      return t`We could not sign you in with that account. The sign-in was cancelled, expired or was not accepted. Try again or use the email link.`;
    case "rate_limited":
      return t`Too many sign-in attempts. Try again later.`;
    default:
      return t`We could not finish the sign-in with that account. Try again or use the email link.`;
  }
}

export function Page() {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const [email, setEmail] = useState("");
  const [token] = useState(readToken);
  const [{ socialError, socialDone }] = useState(readQuery);
  const socialErrorText = useSocialErrorText(socialError);
  const started = useRef(false);
  const resumed = useRef(false);
  const providers = useQuery({
    queryKey: ["auth-options"],
    queryFn: () => api<{ socialProviders: ("google" | "github")[] }>("GET", "/v1/store/auth/options"),
    retry: false,
    staleTime: Number.POSITIVE_INFINITY,
  });

  const send = useMutation({ mutationFn: () => api("POST", "/v1/store/auth/magic-link", { email }) });
  const redeem = useMutation({
    mutationFn: (value: string) => api<StoreAccount>("POST", "/v1/store/auth/magic-link/verify", { token: value }),
    onSuccess: (account) => {
      queryClient.setQueryData(meQuery.queryKey, account);
      continueAfterSignIn(account);
    },
  });

  const resume = useMutation({
    mutationFn: () => continueAfterSocialSignIn(queryClient),
  });

  const resumeFailed = resume.data === false || resume.isError;
  const { mutate: startResume } = resume;

  useEffect(() => {
    if (socialDone && !resumed.current) {
      resumed.current = true;
      startResume();
    }
  }, [socialDone, startResume]);

  useEffect(() => {
    if (token || socialDone) {
      return;
    }
    const recheck = () => {
      if (document.visibilityState === "visible") {
        void continueWhenSignedInElsewhere(queryClient);
      }
    };
    window.addEventListener("focus", recheck);
    document.addEventListener("visibilitychange", recheck);
    return () => {
      window.removeEventListener("focus", recheck);
      document.removeEventListener("visibilitychange", recheck);
    };
  }, [token, socialDone, queryClient]);

  useEffect(() => {
    if (token && !started.current) {
      started.current = true;
      window.history.replaceState(null, "", window.location.pathname);
      redeem.mutate(token);
    }
  }, [token, redeem]);

  if (socialDone && !resumeFailed) {
    return (
      <div className="mx-auto flex max-w-sm flex-col gap-4 py-10">
        <title>{t`Signing you in`}</title>
        <h1 className="font-semibold text-2xl tracking-[-0.02em]">
          <Trans>Signing you in</Trans>
        </h1>
        <p role="status" className="text-muted-foreground text-sm">
          <Trans>Finishing your sign-in…</Trans>
        </p>
      </div>
    );
  }

  if (token) {
    return (
      <div className="mx-auto flex max-w-sm flex-col gap-4 py-10">
        <title>{t`Signing you in`}</title>
        <h1 className="font-semibold text-2xl tracking-[-0.02em]">
          <Trans>Signing you in</Trans>
        </h1>
        {redeem.isError ? (
          <>
            <FormError error={redeem.error} />
            <a href={`${storeBasepath(window.location.pathname)}/sign-in`} className="text-link text-sm underline">
              <Trans>Request a new link</Trans>
            </a>
          </>
        ) : (
          <p role="status" className="text-muted-foreground text-sm">
            <Trans>Checking your link…</Trans>
          </p>
        )}
      </div>
    );
  }

  return (
    <div className="mx-auto flex max-w-sm flex-col gap-6 py-10">
      <title>{t`Sign in`}</title>
      <div>
        <h1 className="font-semibold text-2xl tracking-[-0.02em]">
          <Trans>Sign in to buy</Trans>
        </h1>
        <p className="mt-1 text-muted-foreground text-sm">
          <Trans>No password. We email you a link that signs you in once.</Trans>
        </p>
      </div>
      {socialErrorText !== null && !send.isSuccess && <FormError error={new Error(socialErrorText)} />}
      {socialDone && resumeFailed && <FormError error={new Error(t`Your sign-in did not finish. Sign in again.`)} />}
      {send.isSuccess ? (
        <Notice>
          <Trans>If the address can receive mail, a sign-in link is on its way. It expires soon.</Trans>
        </Notice>
      ) : (
        <form
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            send.mutate();
          }}
        >
          <Field label={t`Email`} htmlFor="email">
            <Input
              id="email"
              name="email"
              type="email"
              autoComplete="email"
              spellCheck={false}
              required
              value={email}
              onChange={(event) => setEmail(event.target.value)}
            />
          </Field>
          {send.isError && !hasCode(send.error, "rate_limited") && <FormError error={send.error} />}
          {hasCode(send.error, "rate_limited") && (
            <FormError error={new Error(t`Too many attempts. Try again in a few minutes.`)} />
          )}
          <Button type="submit" size="lg" isLoading={send.isPending}>
            <Trans>Email me a sign-in link</Trans>
          </Button>
        </form>
      )}
      {(providers.data?.socialProviders.length ?? 0) > 0 && (
        <div className="flex flex-col gap-2 border-t pt-6">
          {providers.data?.socialProviders.map((provider) => (
            <a
              key={provider}
              href={`${apiRoot(window.location.pathname)}/v1/store/auth/sign-in/${provider}`}
              className="inline-flex h-11 items-center justify-center rounded-md border bg-card font-medium text-sm hover:bg-accent"
            >
              {provider === "google" ? t`Continue with Google` : t`Continue with GitHub`}
            </a>
          ))}
        </div>
      )}
    </div>
  );
}
