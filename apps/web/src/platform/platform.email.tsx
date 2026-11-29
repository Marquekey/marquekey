import { Trans, useLingui } from "@lingui/react/macro";
import { fieldMessageOf } from "@marquekey/ui/api-error.ts";
import { Button } from "@marquekey/ui/button.tsx";
import { Field, FormError, Input, Notice } from "@marquekey/ui/form.tsx";
import { FormCard, FormSection } from "@marquekey/ui/form-section.tsx";
import { LoadingOrError } from "@marquekey/ui/page-state.tsx";
import { Select } from "@marquekey/ui/select.tsx";
import { useId, useState } from "react";
import {
  type EmailSettings,
  type SmtpSecurity as Security,
  useEmailSettings,
  useSendTestEmail,
  useUpdateEmailSettings,
} from "./platform.queries.ts";

const DEFAULT_PORTS: Record<Security, number> = { tls: 465, starttls: 587, none: 25 };

function EmailForm({ current }: { current: EmailSettings }) {
  const { t } = useLingui();
  const ids = { host: useId(), port: useId(), security: useId(), username: useId(), password: useId(), from: useId() };
  const [host, setHost] = useState(current.host ?? "");
  const [security, setSecurity] = useState<Security>(current.security ?? "starttls");
  const [port, setPort] = useState(String(current.port ?? DEFAULT_PORTS.starttls));
  const [username, setUsername] = useState(current.username ?? "");
  const [password, setPassword] = useState("");
  const [from, setFrom] = useState(current.from ?? "");
  const save = useUpdateEmailSettings();
  const sendTest = useSendTestEmail();
  const submit = () =>
    save.mutate(
      {
        host: host.trim(),
        port: Number(port),
        security,
        username: username.trim() === "" ? null : username.trim(),
        ...(password === "" ? {} : { password }),
        from: from.trim(),
      },
      { onSuccess: () => setPassword("") },
    );
  const passwordHint =
    current.hasStoredCredential && username.trim() === current.username && host.trim() === current.host
      ? t`A password is saved. Leave it empty to keep it; it is never shown again.`
      : t`Saved encrypted on the server and never shown again.`;
  return (
    <FormCard
      id="email-settings"
      label={t`Outgoing email`}
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
      actions={
        <>
          <Button
            type="button"
            variant="outline"
            isLoading={sendTest.isPending}
            disabled={!current.isConfigured}
            aria-describedby={current.isConfigured ? undefined : `${ids.host}-test-reason`}
            onClick={() => sendTest.mutate()}
          >
            <Trans>Send test email</Trans>
          </Button>
          <Button type="submit" isLoading={save.isPending}>
            <Trans>Save email server</Trans>
          </Button>
        </>
      }
    >
      <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_8rem]">
        <Field label={t`SMTP host`} htmlFor={ids.host} error={fieldMessageOf(save.error, "host")}>
          <Input
            id={ids.host}
            required
            autoComplete="off"
            spellCheck={false}
            placeholder="smtp.example.com…"
            value={host}
            onChange={(event) => setHost(event.target.value)}
          />
        </Field>
        <Field label={t`Port`} htmlFor={ids.port} error={fieldMessageOf(save.error, "port")}>
          <Input
            id={ids.port}
            type="number"
            inputMode="numeric"
            required
            min={1}
            max={65535}
            autoComplete="off"
            value={port}
            onChange={(event) => setPort(event.target.value)}
          />
        </Field>
      </div>
      <Field label={t`Encryption`} htmlFor={ids.security} error={fieldMessageOf(save.error, "security")}>
        <Select
          id={ids.security}
          value={security}
          onChange={(event) => {
            const next = event.target.value as Security;
            if (port.trim() === "" || port === String(DEFAULT_PORTS[security])) {
              setPort(String(DEFAULT_PORTS[next]));
            }
            setSecurity(next);
          }}
        >
          <option value="starttls">{t`STARTTLS (usually port 587)`}</option>
          <option value="tls">{t`TLS from the start (usually port 465)`}</option>
          <option value="none">{t`None, only inside a private network`}</option>
        </Select>
      </Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field
          label={t`Username`}
          htmlFor={ids.username}
          error={fieldMessageOf(save.error, "username")}
          hint={t`Empty when the server does not ask for one.`}
        >
          <Input
            id={ids.username}
            autoComplete="off"
            spellCheck={false}
            value={username}
            onChange={(event) => setUsername(event.target.value)}
          />
        </Field>
        <Field
          label={t`Password`}
          htmlFor={ids.password}
          error={fieldMessageOf(save.error, "password")}
          hint={passwordHint}
        >
          <Input
            id={ids.password}
            type="password"
            autoComplete="new-password"
            disabled={username.trim() === ""}
            value={password}
            onChange={(event) => setPassword(event.target.value)}
          />
        </Field>
      </div>
      <Field
        label={t`Sender`}
        htmlFor={ids.from}
        error={fieldMessageOf(save.error, "from")}
        hint={t`Name and address, for example Licenses <licenses@example.com>.`}
      >
        <Input
          id={ids.from}
          required
          autoComplete="off"
          spellCheck={false}
          value={from}
          onChange={(event) => setFrom(event.target.value)}
        />
      </Field>
      {save.isSuccess && (
        <Notice>
          <Trans>Saved. Queued emails go out with this server.</Trans>
        </Notice>
      )}
      <FormError error={save.error} />
      {!current.isConfigured && (
        <p id={`${ids.host}-test-reason`} className="text-muted-foreground text-xs">
          <Trans>Save the email server first to send a test email.</Trans>
        </p>
      )}
      {sendTest.isSuccess && (
        <Notice>
          <Trans>Test email sent to {sendTest.data.to}. It uses the saved server, not unsaved changes.</Trans>
        </Notice>
      )}
      <FormError error={sendTest.error} />
    </FormCard>
  );
}

export function EmailSection() {
  const { t } = useLingui();
  const email = useEmailSettings();
  return (
    <FormSection
      title={t`Outgoing email`}
      description={
        <Trans>
          The server that sends invitations, password resets and license keys for every organization on this instance.
        </Trans>
      }
    >
      {email.data ? <EmailForm current={email.data} /> : <LoadingOrError error={email.error} />}
    </FormSection>
  );
}
