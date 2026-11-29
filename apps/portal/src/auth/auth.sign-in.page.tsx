import { Trans, useLingui } from "@lingui/react/macro";
import { Button } from "@marquekey/ui/button.tsx";
import { Field, FormError, Input, Notice } from "@marquekey/ui/form.tsx";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { api, hasCode } from "../infra/api.ts";
import { portalBasepath } from "../infra/mode.ts";
import { meQuery } from "../infra/queries.ts";
import { takeReturn } from "../infra/return-to.ts";
import type { PortalAccount } from "../infra/types.ts";

export const route = "/sign-in";

function readToken(): string | null {
  return new URLSearchParams(window.location.hash.slice(1)).get("token");
}

export function Page() {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const [email, setEmail] = useState("");
  const [token] = useState(readToken);
  const started = useRef(false);
  const basepath = portalBasepath(window.location.pathname);

  const send = useMutation({ mutationFn: () => api("POST", "/v1/store/auth/magic-link", { email }) });
  const redeem = useMutation({
    mutationFn: (value: string) => api<PortalAccount>("POST", "/v1/store/auth/magic-link/verify", { token: value }),
    onSuccess: (account) => {
      queryClient.setQueryData(meQuery.queryKey, account);
      window.location.replace(takeReturn() ?? `${basepath}/`);
    },
  });

  useEffect(() => {
    if (token && !started.current) {
      started.current = true;
      window.history.replaceState(null, "", window.location.pathname);
      redeem.mutate(token);
    }
  }, [token, redeem]);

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
            <a href={`${basepath}/sign-in`} className="text-link text-sm underline">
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
          <Trans>Sign in to manage your licenses</Trans>
        </h1>
        <p className="mt-1 text-muted-foreground text-sm">
          <Trans>No password. We email you a link that signs you in once.</Trans>
        </p>
      </div>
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
    </div>
  );
}
