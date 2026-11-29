import { Trans, useLingui } from "@lingui/react/macro";
import { isLocaleAvailable } from "@marquekey/i18n";
import { currentLocale, writeLocaleCookie } from "@marquekey/i18n/browser";
import { authRequest, fieldMessageOf } from "@marquekey/ui/api-error.ts";
import { Button } from "@marquekey/ui/button.tsx";
import { Field, FormError, Input, Notice } from "@marquekey/ui/form.tsx";
import { FormCard } from "@marquekey/ui/form-section.tsx";
import { PageHeader } from "@marquekey/ui/page-header.tsx";
import { Select } from "@marquekey/ui/select.tsx";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { UserRound } from "lucide-react";
import { useId, useState } from "react";
import { api } from "../infra/api.ts";
import { localesQuery } from "../infra/locales.ts";
import { useReauth } from "../infra/reauth.tsx";
import { authOptionsQuery, useMe } from "../infra/session.ts";
import { PasskeysSection } from "./profile.passkeys.tsx";
import { accountChanges, INSTANCE_LANGUAGE } from "./profile.queries.ts";
import { SessionsSection } from "./profile.sessions.tsx";
import { TwoFactorSection } from "./profile.two-factor.tsx";

export const route = "/profile";

function AccountForm() {
  const { t } = useLingui();
  const me = useMe();
  const queryClient = useQueryClient();
  const nameId = useId();
  const languageId = useId();
  const [name, setName] = useState(me.user.name);
  const [locale, setLocale] = useState(me.user.locale ?? INSTANCE_LANGUAGE);
  const languages = useQuery(localesQuery);
  const save = useMutation({
    mutationFn: () => api("PATCH", "/v1/me", accountChanges({ name, locale }, me.user)),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["me"] });
      if (locale !== INSTANCE_LANGUAGE && isLocaleAvailable(locale) && locale !== currentLocale()) {
        writeLocaleCookie(locale);
        window.location.reload();
      }
    },
  });
  return (
    <FormCard
      id="account"
      label={t`Account`}
      onSubmit={(event) => {
        event.preventDefault();
        save.mutate();
      }}
      actions={
        <Button type="submit" isLoading={save.isPending}>
          <Trans>Save changes</Trans>
        </Button>
      }
    >
      <p className="text-muted-foreground text-sm">
        <Trans>Signed in as {me.user.email}</Trans>
      </p>
      <Field label={t`Name`} htmlFor={nameId} error={fieldMessageOf(save.error, "name")}>
        <Input
          id={nameId}
          required
          autoComplete="name"
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
      </Field>
      <Field label={t`Language`} htmlFor={languageId} error={fieldMessageOf(save.error, "locale")}>
        <Select id={languageId} value={locale} onChange={(event) => setLocale(event.target.value)}>
          <option value={INSTANCE_LANGUAGE}>{t`Instance language`}</option>
          {(languages.data?.available ?? []).map((language) => (
            <option key={language.code} value={language.code} lang={language.code}>
              {language.name}
            </option>
          ))}
        </Select>
      </Field>
      {save.isSuccess && (
        <Notice>
          <Trans>Saved.</Trans>
        </Notice>
      )}
      <FormError error={save.error} />
    </FormCard>
  );
}

function PasswordForm() {
  const { t } = useLingui();
  const withReauth = useReauth();
  const currentId = useId();
  const nextId = useId();
  const options = useQuery(authOptionsQuery);
  const minLength = options.data?.credentialRules.minLength ?? 12;
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const change = useMutation({
    mutationFn: () => withReauth(() => authRequest("POST", "/change-password", { currentPassword, newPassword })),
    onSuccess: () => {
      setCurrentPassword("");
      setNewPassword("");
    },
  });
  return (
    <FormCard
      id="password"
      label={t`Password`}
      onSubmit={(event) => {
        event.preventDefault();
        change.mutate();
      }}
      actions={
        <Button type="submit" isLoading={change.isPending}>
          <Trans>Change password</Trans>
        </Button>
      }
    >
      <Field label={t`Current password`} htmlFor={currentId} error={fieldMessageOf(change.error, "currentPassword")}>
        <Input
          id={currentId}
          type="password"
          required
          autoComplete="current-password"
          value={currentPassword}
          onChange={(event) => setCurrentPassword(event.target.value)}
        />
      </Field>
      <Field
        label={t`New password`}
        htmlFor={nextId}
        error={fieldMessageOf(change.error, "newPassword")}
        hint={t`At least ${minLength} characters. Your other sessions are signed out.`}
      >
        <Input
          id={nextId}
          type="password"
          required
          minLength={minLength}
          autoComplete="new-password"
          value={newPassword}
          onChange={(event) => setNewPassword(event.target.value)}
        />
      </Field>
      {change.isSuccess && (
        <Notice>
          <Trans>Your password changed.</Trans>
        </Notice>
      )}
      <FormError error={change.error} />
    </FormCard>
  );
}

export function Page() {
  const { t } = useLingui();
  const me = useMe();
  return (
    <div className="flex max-w-3xl flex-col gap-8">
      <title>{t`Profile and security`}</title>
      <PageHeader
        icon={UserRound}
        title={t`Profile and security`}
        description={t`Your name, your language and how you sign in.`}
      />
      <AccountForm />
      {me.user.emailLogin && <PasswordForm />}
      <TwoFactorSection />
      <PasskeysSection />
      <SessionsSection />
    </div>
  );
}
