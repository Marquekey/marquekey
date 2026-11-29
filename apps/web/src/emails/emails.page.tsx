import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import type { Permission } from "@marquekey/platform/roles";
import { fieldMessageOf } from "@marquekey/ui/api-error.ts";
import { Badge } from "@marquekey/ui/badge.tsx";
import { Button } from "@marquekey/ui/button.tsx";
import { EmptyState } from "@marquekey/ui/empty-state.tsx";
import { Field, FormError, Input, Notice } from "@marquekey/ui/form.tsx";
import { FormCard } from "@marquekey/ui/form-section.tsx";
import { PageHeader } from "@marquekey/ui/page-header.tsx";
import { LoadingOrError } from "@marquekey/ui/page-state.tsx";
import { Select } from "@marquekey/ui/select.tsx";
import { TabPanel, Tabs } from "@marquekey/ui/tabs.tsx";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { Mail } from "lucide-react";
import { useId, useState } from "react";
import { useAllows } from "../infra/can.ts";
import { LiveWrites } from "../infra/live-writes.tsx";
import { itemsOf, useAllItems } from "../infra/paged.ts";
import type { NavEntry } from "../infra/pages.ts";
import { productListQuery } from "../products/products.queries.ts";
import {
  type DnsCheck,
  type EmailLocale,
  type EmailSender,
  LOCALE_CODES,
  outboxDetailQuery,
  outboxQuery,
  type RecordStatus,
  type SmtpSecurity,
  senderQuery,
  templatesQuery,
  useCheckDns,
  useSaveSender,
} from "./emails.queries.ts";
import { ScopeSelect, TemplateEditor } from "./emails.template-editor.tsx";

export const route = "/emails";

export const permission: Permission = "brands:manage";

export const nav: NavEntry = { section: "brand", label: msg`Emails`, icon: Mail };

const DEFAULT_PORTS: Record<SmtpSecurity, number> = { tls: 465, starttls: 587, none: 25 };

function TemplatesTab() {
  const { t } = useLingui();
  const keyId = useId();
  const localeId = useId();
  const [productId, setProductId] = useState<string | null>(null);
  const [key, setKey] = useState("license_key");
  const [locale, setLocale] = useState<EmailLocale>("en");
  const canListProducts = useAllows("products.list");
  const products = useAllItems({ ...productListQuery(false), enabled: canListProducts });
  const templates = useQuery(templatesQuery(productId));
  const entry = templates.data?.keys.find((candidate) => candidate.emailKey === key) ?? templates.data?.keys[0];
  const template = entry?.templates.find((candidate) => candidate.locale === locale);
  return (
    <div className="flex flex-col gap-6">
      <div className="grid gap-3 sm:grid-cols-3">
        <ScopeSelect
          products={products.items.map((product) => ({ id: product.id, name: product.name }))}
          value={productId}
          onChange={setProductId}
        />
        <Field label={t`Email`} htmlFor={keyId}>
          <Select
            id={keyId}
            aria-label={t`Email`}
            value={entry?.emailKey ?? key}
            onChange={(event) => setKey(event.target.value)}
          >
            {(templates.data?.keys ?? []).map((candidate) => (
              <option key={candidate.emailKey} value={candidate.emailKey}>
                {candidate.emailKey}
              </option>
            ))}
          </Select>
        </Field>
        <Field label={t`Language`} htmlFor={localeId}>
          <Select id={localeId} value={locale} onChange={(event) => setLocale(event.target.value as EmailLocale)}>
            {LOCALE_CODES.map((code) => (
              <option key={code} value={code}>
                {code}
              </option>
            ))}
          </Select>
        </Field>
      </div>
      {entry && template ? (
        <>
          <p className="text-muted-foreground text-sm">
            {template.source === "default" && <Trans>Using the default text.</Trans>}
            {template.source === "vendor" && <Trans>Using your text for all products.</Trans>}
            {template.source === "product" && <Trans>Using your text for this product.</Trans>}
          </p>
          <TemplateEditor
            key={`${productId}:${entry.emailKey}:${locale}:${template.updatedAt}`}
            entry={entry}
            locale={locale}
            productId={productId}
            template={template}
          />
        </>
      ) : (
        <LoadingOrError error={templates.error} />
      )}
    </div>
  );
}

const TONES = { pass: "success", missing: "warning", unknown: "neutral", not_checked: "neutral" } as const;

function DnsRow({ name, check }: { name: string; check: { status: RecordStatus; record: string | null } }) {
  const { t } = useLingui();
  const labels: Record<RecordStatus, string> = {
    pass: t`Found`,
    missing: t`Missing`,
    unknown: t`Could not be checked`,
    not_checked: t`Not checked`,
  };
  return (
    <li className="flex flex-wrap items-center gap-3 py-2">
      <span className="w-16 font-medium text-sm">{name}</span>
      <Badge tone={TONES[check.status]} hasGlyph>
        {labels[check.status]}
      </Badge>
      {check.record && <code className="min-w-0 truncate text-muted-foreground text-xs">{check.record}</code>}
    </li>
  );
}

function SenderForm({ current }: { current: EmailSender }) {
  const { t } = useLingui();
  const ids = {
    from: useId(),
    name: useId(),
    dkim: useId(),
    host: useId(),
    port: useId(),
    security: useId(),
    user: useId(),
    password: useId(),
  };
  const [fromAddress, setFromAddress] = useState(current.fromAddress ?? "");
  const [fromName, setFromName] = useState(current.fromName ?? "");
  const [dkim, setDkim] = useState(current.dkimSelector ?? "");
  const [isOwn, setIsOwn] = useState(current.usesOwnSmtp);
  const [host, setHost] = useState(current.host ?? "");
  const [security, setSecurity] = useState<SmtpSecurity>(current.security ?? "starttls");
  const [port, setPort] = useState(String(current.port ?? DEFAULT_PORTS.starttls));
  const [username, setUsername] = useState(current.username ?? "");
  const [password, setPassword] = useState("");
  const save = useSaveSender();
  const dns = useCheckDns();
  const nullable = (value: string) => (value.trim() === "" ? null : value.trim());
  return (
    <div className="flex flex-col gap-6">
      <FormCard
        id="email-sender"
        label={t`Sender`}
        onSubmit={(event) => {
          event.preventDefault();
          save.mutate(
            {
              fromAddress: fromAddress.trim(),
              fromName: nullable(fromName),
              dkimSelector: nullable(dkim),
              smtp: isOwn
                ? {
                    host: host.trim(),
                    port: Number(port),
                    security,
                    username: nullable(username),
                    ...(password === "" ? {} : { password }),
                  }
                : null,
            },
            { onSuccess: () => setPassword("") },
          );
        }}
        actions={
          <Button type="submit" isLoading={save.isPending}>
            <Trans>Save sender</Trans>
          </Button>
        }
      >
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={t`From address`} htmlFor={ids.from} error={fieldMessageOf(save.error, "fromAddress")}>
            <Input
              id={ids.from}
              type="email"
              required
              autoComplete="off"
              value={fromAddress}
              onChange={(event) => setFromAddress(event.target.value)}
            />
          </Field>
          <Field
            label={t`From name`}
            htmlFor={ids.name}
            error={fieldMessageOf(save.error, "fromName")}
            hint={t`Empty uses the name of your brand.`}
          >
            <Input
              id={ids.name}
              autoComplete="off"
              value={fromName}
              onChange={(event) => setFromName(event.target.value)}
            />
          </Field>
        </div>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={isOwn} onChange={(event) => setIsOwn(event.target.checked)} />
          <Trans>Use my own SMTP server instead of the one of this instance</Trans>
        </label>
        {isOwn && (
          <>
            <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_8rem_14rem]">
              <Field label={t`SMTP host`} htmlFor={ids.host} error={fieldMessageOf(save.error, "smtp.host")}>
                <Input
                  id={ids.host}
                  required
                  autoComplete="off"
                  spellCheck={false}
                  value={host}
                  onChange={(event) => setHost(event.target.value)}
                />
              </Field>
              <Field label={t`Port`} htmlFor={ids.port} error={fieldMessageOf(save.error, "smtp.port")}>
                <Input
                  id={ids.port}
                  type="number"
                  inputMode="numeric"
                  required
                  min={1}
                  max={65535}
                  value={port}
                  onChange={(event) => setPort(event.target.value)}
                />
              </Field>
              <Field label={t`Encryption`} htmlFor={ids.security} error={fieldMessageOf(save.error, "smtp.security")}>
                <Select
                  id={ids.security}
                  value={security}
                  onChange={(event) => {
                    const next = event.target.value as SmtpSecurity;
                    if (port === String(DEFAULT_PORTS[security])) {
                      setPort(String(DEFAULT_PORTS[next]));
                    }
                    setSecurity(next);
                  }}
                >
                  <option value="starttls">STARTTLS</option>
                  <option value="tls">TLS</option>
                  <option value="none">{t`None`}</option>
                </Select>
              </Field>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label={t`Username`} htmlFor={ids.user} error={fieldMessageOf(save.error, "smtp.username")}>
                <Input
                  id={ids.user}
                  autoComplete="off"
                  spellCheck={false}
                  value={username}
                  onChange={(event) => setUsername(event.target.value)}
                />
              </Field>
              <Field
                label={t`Password`}
                htmlFor={ids.password}
                error={fieldMessageOf(save.error, "smtp.password")}
                hint={
                  current.hasStoredCredential
                    ? t`A password is saved. Leave it empty to keep it; it is never shown again.`
                    : t`Saved encrypted on the server and never shown again.`
                }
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
          </>
        )}
        <Field
          label={t`DKIM selector`}
          htmlFor={ids.dkim}
          error={fieldMessageOf(save.error, "dkimSelector")}
          hint={t`Used only to check your DNS. Your provider signs the emails.`}
        >
          <Input
            id={ids.dkim}
            autoComplete="off"
            spellCheck={false}
            value={dkim}
            onChange={(event) => setDkim(event.target.value)}
          />
        </Field>
        {save.isSuccess && (
          <Notice>
            <Trans>Saved.</Trans>
          </Notice>
        )}
        <FormError error={save.error} />
      </FormCard>
      {current.isConfigured && (
        <section className="flex flex-col gap-3 rounded-xl border bg-card p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="font-medium text-base">
              <Trans>SPF, DKIM and DMARC</Trans>
            </h2>
            <Button variant="outline" isLoading={dns.isPending} onClick={() => dns.mutate()}>
              <Trans>Check DNS</Trans>
            </Button>
          </div>
          {dns.data ? (
            <DnsResult check={dns.data} />
          ) : (
            <p className="text-muted-foreground text-sm">
              <Trans>Checks the DNS of the domain of your From address. Read only.</Trans>
            </p>
          )}
          <FormError error={dns.error} />
        </section>
      )}
    </div>
  );
}

function DnsResult({ check }: { check: DnsCheck }) {
  return (
    <ul className="flex flex-col divide-y" aria-label={check.domain}>
      <DnsRow name="SPF" check={check.spf} />
      <DnsRow name="DKIM" check={check.dkim} />
      <DnsRow name="DMARC" check={check.dmarc} />
    </ul>
  );
}

function OutboxDetail({ id }: { id: string }) {
  const { t } = useLingui();
  const detail = useQuery(outboxDetailQuery(id));
  if (!detail.data) {
    return <LoadingOrError error={detail.error} />;
  }
  return detail.data.html ? (
    <iframe
      title={t`Email preview`}
      sandbox=""
      srcDoc={detail.data.html}
      className="h-[28rem] w-full rounded-xl border bg-white"
    />
  ) : (
    <p className="text-muted-foreground text-sm">
      <Trans>The content of this email can no longer be opened.</Trans>
    </p>
  );
}

function InboxTab() {
  const { t } = useLingui();
  const outbox = useInfiniteQuery(outboxQuery);
  const [selected, setSelected] = useState<string | null>(null);
  const emails = itemsOf(outbox.data);
  if (!outbox.data) {
    return <LoadingOrError error={outbox.error} />;
  }
  if (emails.length === 0) {
    return (
      <EmptyState
        icon={Mail}
        title={t`No emails in this mode yet`}
        description={t`In test mode, emails to people who are not users of your organization are kept here instead of being sent.`}
      />
    );
  }
  const tones = {
    sent: "success",
    pending: "neutral",
    held_quota: "warning",
    failed: "destructive",
    suppressed_test: "warning",
  } as const;
  const labels = {
    sent: t`Sent`,
    pending: t`Waiting`,
    held_quota: t`Waiting for the monthly email quota`,
    failed: t`Failed`,
    suppressed_test: t`Kept in test mode`,
  } as const;
  return (
    <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
      <ul className="flex flex-col divide-y rounded-xl border bg-card">
        {emails.map((email) => (
          <li key={email.id}>
            <button
              type="button"
              aria-pressed={selected === email.id}
              onClick={() => setSelected(email.id)}
              className="flex w-full flex-col gap-1 px-4 py-3 text-left hover:bg-muted aria-pressed:bg-muted"
            >
              <span className="flex items-center justify-between gap-2">
                <span className="truncate font-medium text-sm">{email.subject ?? t`Unavailable`}</span>
                <Badge tone={tones[email.status]}>{labels[email.status]}</Badge>
              </span>
              <span className="truncate text-muted-foreground text-xs">{email.to}</span>
              {email.lastError && <span className="truncate text-destructive text-xs">{email.lastError}</span>}
            </button>
          </li>
        ))}
      </ul>
      {selected ? (
        <OutboxDetail id={selected} />
      ) : (
        <p className="text-muted-foreground text-sm">
          <Trans>Choose an email to see how it looks.</Trans>
        </p>
      )}
    </div>
  );
}

type TabValue = "templates" | "sender" | "inbox";

export function Page() {
  const { t } = useLingui();
  const [tab, setTab] = useState<TabValue>("templates");
  const tabsId = useId();
  const canSeeSender = useAllows("emailSender.get");
  const sender = useQuery({ ...senderQuery, enabled: canSeeSender });
  return (
    <>
      <title>{t`Emails`}</title>
      <PageHeader
        title={t`Emails`}
        icon={Mail}
        description={t`The emails your customers get, with your brand, your texts and your sender.`}
      />
      <div className="flex flex-col gap-6">
        <Tabs
          label={t`Emails`}
          idBase={tabsId}
          value={tab}
          onChange={setTab}
          tabs={[
            { value: "templates", label: t`Templates` },
            ...(canSeeSender
              ? [
                  { value: "sender" as const, label: t`Sender and DNS` },
                  { value: "inbox" as const, label: t`Sent and kept` },
                ]
              : []),
          ]}
        />
        <LiveWrites>
          <TabPanel idBase={tabsId} value={tab}>
            {tab === "templates" && <TemplatesTab />}
            {tab === "sender" &&
              (sender.data ? <SenderForm current={sender.data} /> : <LoadingOrError error={sender.error} />)}
            {tab === "inbox" && <InboxTab />}
          </TabPanel>
        </LiveWrites>
      </div>
    </>
  );
}
