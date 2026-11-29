import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import type { Permission } from "@marquekey/platform/roles";
import { fieldMessageOf } from "@marquekey/ui/api-error.ts";
import { Badge } from "@marquekey/ui/badge.tsx";
import { Button } from "@marquekey/ui/button.tsx";
import { ConfirmDialog } from "@marquekey/ui/confirm-dialog.tsx";
import { CopyButton } from "@marquekey/ui/copy-button.tsx";
import { Dialog } from "@marquekey/ui/dialog.tsx";
import { Checkbox, Field, FormError, Input, Notice, Textarea } from "@marquekey/ui/form.tsx";
import { PageHeader } from "@marquekey/ui/page-header.tsx";
import { type RowAction, RowActions } from "@marquekey/ui/row-actions.tsx";
import { Select } from "@marquekey/ui/select.tsx";
import { Switch } from "@marquekey/ui/switch.tsx";
import { Table, TableHead, TableRow, TableState, Td, Th } from "@marquekey/ui/table.tsx";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { Ban, Check, FlaskConical, Pencil, Power, ShieldCheck, Trash2 } from "lucide-react";
import { useId, useState } from "react";
import { EnterpriseGate } from "../../capabilities/capabilities.gate.tsx";
import { domainsQuery } from "../../domains/domains.queries.ts";
import { api } from "../../infra/api.ts";
import { appPath } from "../../infra/base-path.ts";
import { LoadMore } from "../../infra/load-more.tsx";
import { itemsOf, useAllItems } from "../../infra/paged.ts";
import type { NavEntry } from "../../infra/pages.ts";
import { useReauth } from "../../infra/reauth.tsx";
import { AUTH_POLICY_KEY, authPolicyQuery } from "../../users/users.queries.ts";
import { SSO_KEY, type SsoConnection, type SsoTestResult, ssoConnectionsQuery, startSso } from "./sso.queries.ts";

export const route = "/organization/sso";

export const permission: Permission = "sso:manage";

export const nav: NavEntry = {
  section: "enterprise",
  label: msg`Single sign-on`,
  icon: ShieldCheck,
  capability: "auth.sso",
};

type Protocol = SsoConnection["protocol"];

function CopyValue({ label, value }: { label: string; value: string }) {
  const { t } = useLingui();
  return (
    <div className="flex flex-col gap-1">
      <span className="text-muted-foreground text-xs">{label}</span>
      <div className="flex items-center gap-2 rounded-md bg-muted py-1 pr-1 pl-2">
        <code className="min-w-0 flex-1 break-all text-xs" translate="no">
          {value}
        </code>
        <CopyButton value={value} label={t`Copy ${label}`} />
      </div>
    </div>
  );
}

function ConnectionDialog({
  connection,
  open,
  onClose,
}: {
  connection: SsoConnection | null;
  open: boolean;
  onClose: () => void;
}) {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const withReauth = useReauth();
  const domains = useAllItems({ ...domainsQuery, enabled: open });
  const ids = {
    name: useId(),
    protocol: useId(),
    issuer: useId(),
    clientId: useId(),
    clientSecret: useId(),
    metadataUrl: useId(),
    metadataXml: useId(),
  };
  const [protocol, setProtocol] = useState<Protocol>("oidc");
  const [name, setName] = useState("");
  const [issuer, setIssuer] = useState("");
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  const [metadataUrl, setMetadataUrl] = useState("");
  const [metadataXml, setMetadataXml] = useState("");
  const [domainIds, setDomainIds] = useState<string[]>([]);
  const [jitProvisioning, setJitProvisioning] = useState(true);
  const [seed, setSeed] = useState<string | null>(null);
  const key = connection?.id ?? "new";
  if (open && seed !== key) {
    setSeed(key);
    setProtocol(connection?.protocol ?? "oidc");
    setName(connection?.name ?? "");
    setIssuer(connection?.protocol === "oidc" ? connection.issuer : "");
    setClientId(connection?.protocol === "oidc" ? connection.clientId : "");
    setClientSecret("");
    setMetadataUrl("");
    setMetadataXml("");
    setDomainIds(connection?.domains.map((domain) => domain.id) ?? []);
    setJitProvisioning(connection?.jitProvisioning ?? true);
  }
  const shown = connection?.protocol ?? protocol;
  const verified = domains.items.filter((domain) => domain.status === "verified");
  const save = useMutation({
    mutationFn: () => {
      const common = { protocol: shown, name: name.trim(), domainIds, jitProvisioning };
      const oidc = {
        issuer: issuer.trim(),
        clientId: clientId.trim(),
        ...(clientSecret ? { clientSecret } : {}),
      };
      const saml = {
        ...(metadataUrl.trim() ? { idpMetadataUrl: metadataUrl.trim() } : {}),
        ...(metadataXml.trim() ? { idpMetadataXml: metadataXml.trim() } : {}),
      };
      const body = { ...common, ...(shown === "oidc" ? oidc : saml) };
      return withReauth(() =>
        connection
          ? api<SsoConnection>("PATCH", `/v1/sso/connections/${connection.id}`, body)
          : api<SsoConnection>("POST", "/v1/sso/connections", body),
      );
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: SSO_KEY });
      close();
    },
  });
  function close() {
    setSeed(null);
    save.reset();
    onClose();
  }
  return (
    <Dialog
      open={open}
      onClose={close}
      title={connection ? t`Edit SSO connection` : t`New SSO connection`}
      description={t`A new connection starts as a draft. Test it with your own account, then activate it so your team signs in through it.`}
    >
      <form
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          save.mutate();
        }}
      >
        <Field label={t`Name`} htmlFor={ids.name} error={fieldMessageOf(save.error, "name")}>
          <Input
            id={ids.name}
            required
            maxLength={100}
            autoComplete="off"
            placeholder={t`Okta`}
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </Field>
        {!connection && (
          <Field label={t`Protocol`} htmlFor={ids.protocol} error={fieldMessageOf(save.error, "protocol")}>
            <Select
              id={ids.protocol}
              value={protocol}
              onChange={(event) => setProtocol(event.target.value as Protocol)}
            >
              <option value="oidc">{t`OpenID Connect`}</option>
              <option value="saml">{t`SAML 2.0`}</option>
            </Select>
          </Field>
        )}
        {shown === "oidc" ? (
          <>
            <Field
              label={t`Issuer`}
              htmlFor={ids.issuer}
              error={fieldMessageOf(save.error, "issuer")}
              hint={t`The base URL of your identity provider, with https.`}
            >
              <Input
                id={ids.issuer}
                type="url"
                required
                spellCheck={false}
                autoComplete="off"
                placeholder="https://example.okta.com"
                value={issuer}
                onChange={(event) => setIssuer(event.target.value)}
              />
            </Field>
            <Field label={t`Client ID`} htmlFor={ids.clientId} error={fieldMessageOf(save.error, "clientId")}>
              <Input
                id={ids.clientId}
                required
                spellCheck={false}
                autoComplete="off"
                value={clientId}
                onChange={(event) => setClientId(event.target.value)}
              />
            </Field>
            <Field
              label={t`Client secret`}
              htmlFor={ids.clientSecret}
              error={fieldMessageOf(save.error, "clientSecret")}
              hint={connection ? t`Leave it empty to keep the saved secret.` : undefined}
            >
              <Input
                id={ids.clientSecret}
                type="password"
                required={!connection}
                autoComplete="off"
                value={clientSecret}
                onChange={(event) => setClientSecret(event.target.value)}
              />
            </Field>
            {connection?.protocol === "oidc" && (
              <CopyValue label={t`Redirect URL for your identity provider`} value={connection.redirectUrl} />
            )}
          </>
        ) : (
          <>
            <Field
              label={t`Metadata URL`}
              htmlFor={ids.metadataUrl}
              error={fieldMessageOf(save.error, "idpMetadataUrl")}
              hint={t`Or paste the metadata XML below. Leave both empty to keep the saved values.`}
            >
              <Input
                id={ids.metadataUrl}
                type="url"
                spellCheck={false}
                autoComplete="off"
                placeholder="https://idp.example.com/metadata"
                value={metadataUrl}
                onChange={(event) => setMetadataUrl(event.target.value)}
              />
            </Field>
            <Field
              label={t`Metadata XML`}
              htmlFor={ids.metadataXml}
              error={fieldMessageOf(save.error, "idpMetadataXml")}
            >
              <Textarea
                id={ids.metadataXml}
                isCode
                rows={4}
                value={metadataXml}
                onChange={(event) => setMetadataXml(event.target.value)}
              />
            </Field>
            {connection?.protocol === "saml" && (
              <div className="flex flex-col gap-3">
                <CopyValue label={t`Entity ID and metadata URL`} value={connection.spEntityId} />
                <CopyValue label={t`Assertion consumer service URL`} value={connection.acsUrl} />
              </div>
            )}
          </>
        )}
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1 font-medium text-sm">
            <Trans>Email domains</Trans>
          </legend>
          {verified.length === 0 && (
            <p className="text-muted-foreground text-sm">
              <Trans>Verify a domain in Domains first. Only people with an email of a verified domain sign in.</Trans>
            </p>
          )}
          {verified.map((domain) => (
            <Checkbox
              key={domain.id}
              label={domain.hostname}
              checked={domainIds.includes(domain.id)}
              onChange={(event) =>
                setDomainIds((current) =>
                  event.target.checked ? [...current, domain.id] : current.filter((id) => id !== domain.id),
                )
              }
            />
          ))}
        </fieldset>
        <Checkbox
          label={t`Create an account on the first sign-in, with the viewer role`}
          checked={jitProvisioning}
          onChange={(event) => setJitProvisioning(event.target.checked)}
        />
        <FormError error={save.error} />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" onClick={close}>
            <Trans>Cancel</Trans>
          </Button>
          <Button type="submit" isLoading={save.isPending}>
            {connection ? <Trans>Save changes</Trans> : <Trans>Create draft</Trans>}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function Readiness({ connection }: { connection: SsoConnection }) {
  const { t } = useLingui();
  const steps = [
    { label: t`Saved`, isDone: true },
    { label: t`Tested`, isDone: connection.isTested },
    { label: t`Active`, isDone: connection.status === "active" },
  ];
  return (
    <ol className="flex items-center gap-1.5 text-xs" aria-label={t`Setup of ${connection.name}`}>
      {steps.map((step, index) => (
        <li key={step.label} className="flex items-center gap-1.5">
          {index > 0 && (
            <span aria-hidden="true" className={step.isDone ? "h-px w-3 bg-success" : "h-px w-3 bg-border"} />
          )}
          <span className={step.isDone ? "inline-flex items-center gap-1 text-success" : "text-muted-foreground"}>
            {step.isDone && <Check aria-hidden="true" className="size-3" />}
            {step.label}
            {!step.isDone && <span className="sr-only">{t`(pending)`}</span>}
          </span>
        </li>
      ))}
    </ol>
  );
}

function ConnectionRow({
  connection,
  isLocked,
  onEdit,
}: {
  connection: SsoConnection;
  isLocked: boolean;
  onEdit: () => void;
}) {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const withReauth = useReauth();
  const [isDeleting, setIsDeleting] = useState(false);
  const [isDisabling, setIsDisabling] = useState(false);
  const refresh = () => queryClient.invalidateQueries({ queryKey: SSO_KEY });
  const action = (path: string) =>
    withReauth(() => api<SsoConnection>("POST", `/v1/sso/connections/${connection.id}/${path}`));
  const activate = useMutation({ mutationFn: () => action("activate"), onSuccess: refresh });
  const startTest = useMutation({ mutationFn: () => startSso(connection.id, "test", appPath("/organization/sso")) });
  const disable = useMutation({
    mutationFn: () => action("disable"),
    onSuccess: async () => {
      setIsDisabling(false);
      await refresh();
    },
  });
  const remove = useMutation({
    mutationFn: () => withReauth(() => api("DELETE", `/v1/sso/connections/${connection.id}`)),
    onSuccess: async () => {
      setIsDeleting(false);
      await refresh();
    },
  });
  const canActivate = connection.status !== "active" && connection.isTested && connection.domains.length > 0;
  const disableAction: RowAction = { label: t`Disable`, icon: Ban, onSelect: () => setIsDisabling(true) };
  const activateAction: RowAction = {
    label: t`Activate`,
    icon: Power,
    onSelect: () => activate.mutate(),
    ...(canActivate ? {} : { disabledReason: t`Test it and add a verified domain first` }),
  };
  const toggleAction = connection.status === "active" ? disableAction : activateAction;
  const lockedActions = connection.status === "active" ? [disableAction] : [];
  const actions: RowAction[] = isLocked
    ? lockedActions
    : [
        {
          label: t`Test with my account`,
          icon: FlaskConical,
          onSelect: () => startTest.mutate(),
        },
        { label: t`Edit`, icon: Pencil, onSelect: onEdit },
        toggleAction,
        { label: t`Delete`, icon: Trash2, isDestructive: true, onSelect: () => setIsDeleting(true) },
      ];
  const statusLabel = { draft: t`Draft`, active: t`Active`, disabled: t`Disabled` }[connection.status];
  const tone = { draft: "neutral", active: "success", disabled: "warning" } as const;
  return (
    <TableRow>
      <Td className="max-w-64">
        <span className="font-medium" translate="no">
          {connection.name}
        </span>
        <span className="block break-all text-muted-foreground text-xs" translate="no">
          {connection.protocol === "oidc" ? connection.issuer : connection.idpEntityId}
        </span>
        <FormError error={activate.error ?? startTest.error} />
      </Td>
      <Td>{connection.protocol === "oidc" ? t`OpenID Connect` : t`SAML 2.0`}</Td>
      <Td className="text-muted-foreground text-xs">
        {connection.domains.length === 0
          ? t`No domain yet`
          : connection.domains.map((domain) => domain.hostname).join(", ")}
      </Td>
      <Td>
        <div className="flex flex-col items-start gap-1.5">
          <Badge tone={tone[connection.status]} hasGlyph>
            {statusLabel}
          </Badge>
          {connection.status === "draft" && <Readiness connection={connection} />}
        </div>
      </Td>
      <Td align="end">
        <RowActions label={t`Actions for ${connection.name}`} actions={actions} />
        <ConfirmDialog
          open={isDisabling}
          onClose={() => setIsDisabling(false)}
          title={t`Disable this connection?`}
          description={t`Everyone who signed in through it is signed out and cannot sign in with SSO until you activate it again.`}
          confirmLabel={t`Disable connection`}
          onConfirm={() => disable.mutate()}
          isPending={disable.isPending}
          error={disable.error}
        />
        <ConfirmDialog
          open={isDeleting}
          onClose={() => setIsDeleting(false)}
          title={t`Delete this connection?`}
          description={t`Everyone who signs in through it is signed out, and people it created can set a password with Forgot password. This cannot be undone.`}
          confirmLabel={t`Delete connection`}
          onConfirm={() => remove.mutate()}
          isPending={remove.isPending}
          error={remove.error}
        />
      </Td>
    </TableRow>
  );
}

function TestResultNotice({ requestId }: { requestId: string }) {
  const { t } = useLingui();
  const navigate = useNavigate();
  const read = useQuery({
    queryKey: [...SSO_KEY, "test", requestId],
    queryFn: () => api<SsoTestResult>("POST", `/v1/sso/test-results/${requestId}`),
    retry: false,
    staleTime: Number.POSITIVE_INFINITY,
    refetchOnWindowFocus: false,
  });
  const result = read.data;
  return (
    <div className="flex flex-col gap-2">
      <FormError error={read.error} />
      {result?.passed && (
        <Notice tone={result.emailInDomains ? "success" : "warning"}>
          {result.emailInDomains
            ? t`The test passed. The identity provider signed in ${result.email ?? ""} and its email is in a domain of the connection.`
            : t`The test passed, but ${result.email ?? ""} is not in a domain of the connection, so this person could not sign in.`}
        </Notice>
      )}
      {result && !result.passed && <Notice tone="warning">{t`The test failed: ${result.error ?? ""}`}</Notice>}
      {result && (
        <details className="text-sm">
          <summary className="cursor-pointer text-muted-foreground">
            <Trans>What the identity provider sent</Trans>
          </summary>
          <pre className="mt-2 max-h-64 overflow-auto rounded-md bg-muted p-3 text-xs" translate="no">
            {JSON.stringify(result.claims, null, 2)}
          </pre>
        </details>
      )}
      {result && (
        <Button variant="link" size="inline" className="self-start" onClick={() => navigate({ to: route, search: {} })}>
          <Trans>Dismiss</Trans>
        </Button>
      )}
    </div>
  );
}

function RequireSso({ hasActive, isLocked }: { hasActive: boolean; isLocked: boolean }) {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const withReauth = useReauth();
  const policy = useQuery(authPolicyQuery);
  const save = useMutation({
    mutationFn: (ssoRequired: boolean) =>
      withReauth(() =>
        api("PUT", "/v1/auth-policy", {
          sessionMaxAgeHours: policy.data?.sessionMaxAgeHours ?? null,
          sessionIdleMinutes: policy.data?.sessionIdleMinutes ?? null,
          ssoRequired,
        }),
      ),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: AUTH_POLICY_KEY }),
  });
  const isOn = policy.data?.ssoRequired ?? false;
  const [isConfirming, setIsConfirming] = useState(false);
  return (
    <div className="mb-6 flex flex-col gap-2 rounded-lg border p-4">
      <ConfirmDialog
        open={isConfirming}
        onClose={() => setIsConfirming(false)}
        title={t`Require SSO for your team?`}
        description={t`Members with an email in the SSO domains will sign in only through SSO. Owners keep their password and second factor. If the identity provider fails, only owners can get back in.`}
        confirmLabel={t`Require SSO`}
        onConfirm={() => save.mutate(true)}
      />
      <div className="flex items-start justify-between gap-4">
        <div>
          <p className="font-medium text-sm">
            <Trans>Require SSO</Trans>
          </p>
          <p className="max-w-prose text-muted-foreground text-sm">
            {isLocked
              ? t`Not enforced while SSO is not in the license: people with a password sign in with it.`
              : t`Members sign in only through SSO. Owners keep their password and second factor as the way back in if the identity provider fails.`}
          </p>
        </div>
        <Switch
          label={t`Require SSO`}
          checked={isOn}
          disabled={policy.isPending || save.isPending || (!isOn && (!hasActive || isLocked))}
          onCheckedChange={(checked) => (checked ? setIsConfirming(true) : save.mutate(false))}
        />
      </div>
      <FormError error={save.error ?? policy.error} />
    </div>
  );
}

function Connections({ isLocked }: { isLocked: boolean }) {
  const { t } = useLingui();
  const search = useSearch({ strict: false }) as { test?: string };
  const list = useInfiniteQuery(ssoConnectionsQuery);
  const items = itemsOf(list.data);
  const [editing, setEditing] = useState<SsoConnection | null | undefined>(undefined);
  return (
    <>
      <PageHeader
        icon={ShieldCheck}
        title={t`Single sign-on`}
        description={t`Your team signs in to Marquekey with your identity provider, through OpenID Connect or SAML.`}
        actions={
          isLocked ? null : (
            <Button onClick={() => setEditing(null)}>
              <Trans>New connection</Trans>
            </Button>
          )
        }
      />
      {search.test && <TestResultNotice requestId={search.test} />}
      <RequireSso hasActive={items.some((item) => item.status === "active")} isLocked={isLocked} />
      <Table label={t`SSO connections`}>
        <TableHead>
          <tr>
            <Th>
              <Trans>Name</Trans>
            </Th>
            <Th>
              <Trans>Protocol</Trans>
            </Th>
            <Th>
              <Trans>Domains</Trans>
            </Th>
            <Th>
              <Trans>Status</Trans>
            </Th>
            <Th align="end">
              <span className="sr-only">
                <Trans>Actions</Trans>
              </span>
            </Th>
          </tr>
        </TableHead>
        <tbody>
          <TableState
            columns={5}
            isLoading={list.isPending}
            error={list.error}
            isEmpty={items.length === 0}
            emptyIcon={ShieldCheck}
            emptyTitle={t`No SSO connections`}
            emptyDescription={t`Connect Okta, Microsoft Entra ID, Google Workspace or any OpenID Connect or SAML provider.`}
          />
          {items.map((connection) => (
            <ConnectionRow
              key={connection.id}
              connection={connection}
              isLocked={isLocked}
              onEdit={() => setEditing(connection)}
            />
          ))}
        </tbody>
      </Table>
      <LoadMore list={list} />
      <ConnectionDialog
        connection={editing ?? null}
        open={editing !== undefined}
        onClose={() => setEditing(undefined)}
      />
    </>
  );
}

export function Page() {
  const { t } = useLingui();
  return (
    <>
      <title>{t`Single sign-on`}</title>
      <EnterpriseGate capability="auth.sso" feature={t`Single sign-on`} keepWhenLocked>
        {(isLocked) => <Connections isLocked={isLocked} />}
      </EnterpriseGate>
    </>
  );
}
