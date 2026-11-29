import { msg, plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { formatMoney } from "@marquekey/platform/money";
import type { Permission } from "@marquekey/platform/roles";
import { ApiError, fieldMessageOf } from "@marquekey/ui/api-error.ts";
import { Badge } from "@marquekey/ui/badge.tsx";
import { Button } from "@marquekey/ui/button.tsx";
import { Dialog } from "@marquekey/ui/dialog.tsx";
import { Field, FormError, Input, Notice } from "@marquekey/ui/form.tsx";
import { formatDate } from "@marquekey/ui/format.ts";
import { PageHeader } from "@marquekey/ui/page-header.tsx";
import { type RowAction, RowActions } from "@marquekey/ui/row-actions.tsx";
import { Select } from "@marquekey/ui/select.tsx";
import { Table, TableHead, TableRow, TableState, Td, Th } from "@marquekey/ui/table.tsx";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { CreditCard, PlugZap, RefreshCw, Stethoscope, Unplug } from "lucide-react";
import { useId, useState } from "react";
import { api, hasCode } from "../infra/api.ts";
import { useAllows } from "../infra/can.ts";
import { goTo, navigableUrl } from "../infra/go-to.ts";
import { useMode } from "../infra/mode.ts";
import { useAllItems } from "../infra/paged.ts";
import type { NavEntry } from "../infra/pages.ts";
import { productsQuery } from "../infra/product.queries.ts";
import { useVendorId } from "../infra/product-scope.ts";
import { useReauth } from "../infra/reauth.tsx";
import { STATUS_TONE, useStatusLabels } from "../subscriptions/subscriptions.labels.ts";
import {
  connectionsQuery,
  type LiveSubscription,
  type PaidOrder,
  STRIPE_KEY,
  type StripeConnection,
  type StripeInUse,
} from "./stripe.queries.ts";

export const route = "/sales/stripe";

export const permission: Permission = "stripe:manage";

export const operation = "stripeConnections.list";

export const nav: NavEntry = { section: "sales", label: msg`Stripe`, icon: CreditCard };

type Tone = "success" | "warning" | "destructive" | "neutral";

const STATUS_TONES: Record<StripeConnection["status"], Tone> = {
  active: "success",
  error: "warning",
  revoked: "destructive",
  disconnected: "neutral",
};

function useStatusLabel() {
  const { t } = useLingui();
  return (status: StripeConnection["status"]) =>
    ({
      active: t`Connected`,
      error: t`Missing permissions`,
      revoked: t`Access revoked`,
      disconnected: t`Disconnected`,
    })[status];
}

export function callbackError(raw: string | null): "access_denied" | "failed" | null {
  if (raw === null) {
    return null;
  }
  return raw === "access_denied" ? "access_denied" : "failed";
}

function callbackResult(): { connected: string | null; error: string | null } {
  const params = new URLSearchParams(window.location.search);
  return { connected: params.get("connected"), error: callbackError(params.get("error")) };
}

interface KeyResult {
  connection: StripeConnection | null;
  warnings?: "secret_key"[];
}

export function secretKeyAccountOf(saved: KeyResult): string | null {
  return saved.warnings?.includes("secret_key") ? (saved.connection?.accountId ?? null) : null;
}

function KeyDialog({
  open,
  onClose,
  onSaved,
  connection,
}: {
  open: boolean;
  onClose: () => void;
  onSaved: (result: KeyResult) => void;
  connection: StripeConnection | null;
}) {
  const { t } = useLingui();
  const [mode] = useMode();
  const queryClient = useQueryClient();
  const keyId = useId();
  const [secretKey, setSecretKey] = useState("");
  const save = useMutation({
    mutationFn: () =>
      connection
        ? api<KeyResult>("POST", `/v1/stripe/connections/${connection.id}/reconnect`, secretKey ? { secretKey } : {})
        : api<KeyResult>("POST", "/v1/stripe/connections", { secretKey: secretKey.trim() }),
    onSuccess: async (result) => {
      await queryClient.invalidateQueries({ queryKey: STRIPE_KEY });
      setSecretKey("");
      onSaved(result);
      onClose();
    },
  });
  const close = () => {
    setSecretKey("");
    save.reset();
    onClose();
  };
  const missing =
    save.error instanceof ApiError ? navigableUrl(save.error.problem.formUrl as string | undefined) : null;
  const prefix = mode === "live" ? "rk_live_" : "rk_test_";
  return (
    <Dialog
      open={open}
      onClose={close}
      title={connection ? t`Reconnect ${connection.accountId}` : t`Connect with a restricted key`}
      description={
        connection
          ? t`Paste a new key of the same Stripe account, or leave it empty to keep the current key and set up the webhook again.`
          : t`Create a restricted key in Stripe with write access to Checkout, Customers, Products, Prices, Subscriptions, Invoices, Invoice Items, Refunds, Billing Portal and Webhook Endpoints, and read access to Charges, PaymentIntents, Disputes and Invoice Payments.`
      }
    >
      <form
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          save.mutate();
        }}
      >
        <Field
          label={t`Restricted key`}
          htmlFor={keyId}
          error={fieldMessageOf(save.error, "secretKey")}
          hint={t`It starts with ${prefix}. It is stored encrypted and never shown again.`}
        >
          <Input
            id={keyId}
            type="password"
            required={!connection}
            autoComplete="off"
            spellCheck={false}
            maxLength={300}
            placeholder={`${prefix}...`}
            value={secretKey}
            onChange={(e) => setSecretKey(e.target.value)}
          />
        </Field>
        <FormError error={save.error} />
        {missing !== null && (
          <a className="text-sm underline underline-offset-4" href={missing} target="_blank" rel="noreferrer">
            <Trans>Create a key with these permissions in Stripe</Trans>
          </a>
        )}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" onClick={close}>
            <Trans>Cancel</Trans>
          </Button>
          <Button type="submit" isLoading={save.isPending}>
            {connection ? <Trans>Reconnect</Trans> : <Trans>Connect</Trans>}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function LicenseLink({ licenseId }: { licenseId: string | null }) {
  return licenseId ? (
    <Link to={`/licenses/${licenseId}`} className="font-mono text-xs underline underline-offset-4">
      {licenseId}
    </Link>
  ) : (
    <span className="text-muted-foreground text-xs">
      <Trans>No license yet</Trans>
    </span>
  );
}

function InUseList({ inUse }: { inUse: StripeInUse }) {
  const { t, i18n } = useLingui();
  const statusLabels = useStatusLabels();
  return (
    <ul className="m-0 flex list-none flex-col gap-2 p-0" aria-label={t`In use on this account`}>
      {inUse.kind === "subscriptions"
        ? inUse.items.map((item) => (
            <li key={item.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md border p-2 text-sm">
              <LicenseLink licenseId={item.licenseId} />
              <Badge tone={STATUS_TONE[item.status]}>{statusLabels[item.status]}</Badge>
              {item.currentPeriodEnd && (
                <span className="text-muted-foreground">{t`Period ends ${formatDate(item.currentPeriodEnd)}`}</span>
              )}
            </li>
          ))
        : inUse.items.map((item) => (
            <li key={item.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md border p-2 text-sm">
              <LicenseLink licenseId={item.licenseId} />
              <span className="tabular-nums">{formatMoney(item.amount, item.currency, i18n.locale)}</span>
              <span className="text-muted-foreground">
                <Trans>Paid, waiting for Stripe</Trans>
              </span>
            </li>
          ))}
    </ul>
  );
}

function DisconnectDialog({ connection, onClose }: { connection: StripeConnection | null; onClose: () => void }) {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const withReauth = useReauth();
  const confirmId = useId();
  const [confirm, setConfirm] = useState("");
  const [inUse, setInUse] = useState<StripeInUse | null>(null);
  const remove = useMutation({
    mutationFn: (force: boolean) => {
      const query = force ? `?force=true&confirm=${encodeURIComponent(confirm.trim())}` : "";
      return withReauth(() => api("DELETE", `/v1/stripe/connections/${connection?.id ?? ""}${query}`));
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: STRIPE_KEY });
      setConfirm("");
      setInUse(null);
      onClose();
    },
    onError: (error) => {
      if (!(error instanceof ApiError)) {
        return;
      }
      const { orders, subscriptions } = error.problem as { orders?: PaidOrder[]; subscriptions?: LiveSubscription[] };
      if (hasCode(error, "stripe_in_use") && orders) {
        setInUse({ kind: "orders", items: orders });
      } else if (hasCode(error, "stripe_in_use") || (hasCode(error, "stripe_unavailable") && subscriptions)) {
        setInUse({ kind: "subscriptions", items: subscriptions ?? [] });
      }
    },
  });
  const close = () => {
    setConfirm("");
    setInUse(null);
    remove.reset();
    onClose();
  };
  const isWaiting = inUse?.kind === "orders";
  const isForcing = inUse?.kind === "subscriptions";
  const count = inUse?.items.length ?? 0;
  const defaultDescription = t`Checkout and payment links of the products that use this account turn off, and the webhook is removed from Stripe.`;
  const forcingDescription = plural(count, {
    one: "# live subscription still renews through this account. Disconnecting cancels it at the end of its period on Stripe first; its license runs until then and stops renewing.",
    other:
      "# live subscriptions still renew through this account. Disconnecting cancels each one at the end of its period on Stripe first; their licenses run until then and stop renewing.",
  });
  const waitingDescription = plural(count, {
    one: "# paid order is still waiting for Stripe. Nothing was disconnected; try again once Stripe has settled it.",
    other:
      "# paid orders are still waiting for Stripe. Nothing was disconnected; try again once Stripe has settled them.",
  });
  const descriptions = { orders: waitingDescription, subscriptions: forcingDescription };
  const description = inUse ? descriptions[inUse.kind] : defaultDescription;
  return (
    <Dialog
      open={connection !== null}
      onClose={close}
      title={t`Disconnect ${connection?.accountId ?? ""}?`}
      description={description}
    >
      <form
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          remove.mutate(isForcing);
        }}
      >
        {inUse && <InUseList inUse={inUse} />}
        {isForcing && (
          <p className="m-0 text-muted-foreground text-sm">
            <Trans>Cancel them at period end or move them to sales licenses.</Trans>
          </p>
        )}
        {isForcing && (
          <Field label={t`Type the account id to confirm`} htmlFor={confirmId}>
            <Input
              id={confirmId}
              required
              autoComplete="off"
              spellCheck={false}
              placeholder={connection?.accountId}
              value={confirm}
              onChange={(e) => setConfirm(e.target.value)}
            />
          </Field>
        )}
        {!hasCode(remove.error, "stripe_in_use") && <FormError error={remove.error} />}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" onClick={close}>
            <Trans>Cancel</Trans>
          </Button>
          {!isWaiting && (
            <Button
              type="submit"
              variant="destructive"
              isLoading={remove.isPending}
              disabled={isForcing && confirm.trim() !== connection?.accountId}
            >
              {isForcing ? <Trans>Cancel subscriptions and disconnect</Trans> : <Trans>Disconnect</Trans>}
            </Button>
          )}
        </div>
      </form>
    </Dialog>
  );
}

function ConnectionRow({
  connection,
  productNames,
  onReconnect,
  onDisconnect,
}: {
  connection: StripeConnection;
  productNames: string[];
  onReconnect: () => void;
  onDisconnect: () => void;
}) {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const statusLabel = useStatusLabel();
  const check = useMutation({
    mutationFn: () => api<{ isWorking: boolean }>("POST", `/v1/stripe/connections/${connection.id}/test`),
    onSettled: () => queryClient.invalidateQueries({ queryKey: STRIPE_KEY }),
  });
  const reconnect = useMutation({
    mutationFn: () =>
      api<{ authorizeUrl: string | null }>("POST", `/v1/stripe/connections/${connection.id}/reconnect`, {}),
    onSuccess: (data) => {
      if (data.authorizeUrl) {
        goTo(data.authorizeUrl);
      }
    },
  });
  const canCheck = useAllows("stripeConnections.test");
  const canReconnect = useAllows("stripeConnections.reconnect");
  const canDisconnect = useAllows("stripeConnections.delete");
  const isLive = connection.status !== "disconnected";
  const actions: RowAction[] = isLive
    ? [
        ...(canCheck ? [{ label: t`Check connection`, icon: Stethoscope, onSelect: () => check.mutate() }] : []),
        ...(canReconnect
          ? [
              {
                label: t`Reconnect`,
                icon: RefreshCw,
                onSelect: () => (connection.kind === "connect" ? reconnect.mutate() : onReconnect()),
              },
            ]
          : []),
        ...(canDisconnect ? [{ label: t`Disconnect`, icon: Unplug, isDestructive: true, onSelect: onDisconnect }] : []),
      ]
    : [];
  return (
    <TableRow>
      <Td>
        <span translate="no" className="font-medium">
          {connection.accountId}
        </span>
        <span className="block text-muted-foreground text-xs">
          {connection.kind === "connect" ? t`Stripe Connect` : t`Restricted key`}
        </span>
      </Td>
      <Td>
        <Badge tone={STATUS_TONES[connection.status]} hasGlyph>
          {statusLabel(connection.status)}
        </Badge>
        {connection.lastError && connection.status !== "active" && (
          <span className="mt-1 block text-muted-foreground text-xs">{connection.lastError}</span>
        )}
        {check.data && (
          <span className="mt-1 block text-xs" role="status">
            {check.data.isWorking
              ? t`Stripe answered and every permission is in place.`
              : t`The check found a problem.`}
          </span>
        )}
        <FormError error={check.error ?? reconnect.error} />
      </Td>
      <Td className="text-muted-foreground text-sm">
        {productNames.length > 0 ? productNames.join(", ") : t`No products`}
      </Td>
      <Td align="end">
        {actions.length > 0 && <RowActions label={t`Actions for ${connection.accountId}`} actions={actions} />}
      </Td>
    </TableRow>
  );
}

function ProductAssignment({
  product,
  connections,
}: {
  product: { id: string; name: string };
  connections: StripeConnection[];
}) {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const current = connections.find((connection) => connection.productIds.includes(product.id))?.id ?? "";
  const [draft, setDraft] = useState<string | null>(null);
  const chosen = draft ?? current;
  const assign = useMutation({
    mutationFn: (connectionId: string) =>
      connectionId
        ? api("PUT", `/v1/stripe/assignments/${product.id}`, { connectionId })
        : api("DELETE", `/v1/stripe/assignments/${product.id}`),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: STRIPE_KEY }),
  });
  return (
    <TableRow>
      <Td className="font-medium">{product.name}</Td>
      <Td>
        <div className="flex max-w-96 items-center gap-2">
          <Select
            aria-label={t`Stripe account for ${product.name}`}
            value={chosen}
            disabled={assign.isPending}
            onChange={(event) => setDraft(event.target.value)}
          >
            <option value="">{t`No Stripe account`}</option>
            {connections.map((connection) => (
              <option key={connection.id} value={connection.id}>
                {connection.accountId}
              </option>
            ))}
          </Select>
          {chosen !== current && (
            <Button
              size="sm"
              isLoading={assign.isPending}
              onClick={() => assign.mutate(chosen, { onSuccess: () => setDraft(null) })}
            >
              <Trans>Save</Trans>
            </Button>
          )}
        </div>
        <FormError error={assign.error} />
      </Td>
    </TableRow>
  );
}

export function Page() {
  const { t } = useLingui();
  const [mode] = useMode();
  const vendorId = useVendorId();
  const canConnect = useAllows("stripeConnect.start");
  const canAddKey = useAllows("stripeConnections.create");
  const canSetAccount = useAllows("stripeConnections.assign");
  const canClearAccount = useAllows("stripeConnections.unassign");
  const canAssign = canSetAccount && canClearAccount;
  const connections = useInfiniteQuery(connectionsQuery(mode));
  const products = useQuery({ ...productsQuery(vendorId), enabled: canAssign });
  const items = useAllItems(connectionsQuery(mode)).items;
  const usable = items.filter((connection) => connection.status !== "disconnected");
  const [keyFor, setKeyFor] = useState<StripeConnection | null | undefined>(undefined);
  const [disconnecting, setDisconnecting] = useState<StripeConnection | null>(null);
  const [result] = useState(callbackResult);
  const [secretKeyAccount, setSecretKeyAccount] = useState<string | null>(null);
  const start = useMutation({
    mutationFn: () => api<{ url: string }>("GET", "/v1/stripe/connect/start"),
    onSuccess: (data) => goTo(data.url),
  });
  const productName = (id: string) => products.data?.find((product) => product.id === id)?.name ?? id;
  return (
    <>
      <title>{t`Stripe`}</title>
      <PageHeader
        icon={CreditCard}
        title={t`Stripe`}
        description={
          mode === "live"
            ? t`Live payments go to these Stripe accounts. Each product sells through one of them.`
            : t`Test payments use these Stripe accounts in test mode. Stripe test cards work here.`
        }
        actions={
          canConnect || canAddKey ? (
            <div className="flex flex-wrap gap-2">
              {canConnect && (
                <Button variant="outline" onClick={() => start.mutate()} isLoading={start.isPending}>
                  <PlugZap aria-hidden="true" className="size-4" />
                  <Trans>Connect with Stripe</Trans>
                </Button>
              )}
              {canAddKey && (
                <Button onClick={() => setKeyFor(null)}>
                  <Trans>Connect with a key</Trans>
                </Button>
              )}
            </div>
          ) : null
        }
      />
      <FormError error={start.error} />
      {result.connected && (
        <p role="status" className="mb-4 text-sm">
          <Trans>Stripe is connected.</Trans>
        </p>
      )}
      {secretKeyAccount !== null && (
        <div className="mb-4">
          <Notice tone="warning">
            <Trans>
              {secretKeyAccount} is connected with a secret key, which has full access to the Stripe account. A
              restricted key with only the permissions listed under Connect with a key is safer: create one in Stripe
              and use Reconnect to switch to it.
            </Trans>
          </Notice>
        </div>
      )}
      {result.error && (
        <p role="alert" className="mb-4 text-destructive text-sm">
          {result.error === "access_denied"
            ? t`The connection was cancelled in Stripe.`
            : t`Stripe could not be connected. Start again.`}
        </p>
      )}
      <Table label={t`Stripe accounts`}>
        <TableHead>
          <tr>
            <Th>
              <Trans>Account</Trans>
            </Th>
            <Th>
              <Trans>Status</Trans>
            </Th>
            <Th>
              <Trans>Products</Trans>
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
            columns={4}
            isLoading={connections.isPending}
            error={connections.error}
            isEmpty={items.length === 0}
            emptyIcon={CreditCard}
            emptyTitle={t`No Stripe account in this mode`}
            emptyDescription={t`Connect one to turn on checkout and payment links.`}
          />
          {items.map((connection) => (
            <ConnectionRow
              key={connection.id}
              connection={connection}
              productNames={connection.productIds.map(productName)}
              onReconnect={() => setKeyFor(connection)}
              onDisconnect={() => setDisconnecting(connection)}
            />
          ))}
        </tbody>
      </Table>
      {canAssign && usable.length > 0 && (products.data?.length ?? 0) > 0 && (
        <section className="mt-8 flex flex-col gap-3" aria-labelledby="stripe-products">
          <h2 id="stripe-products" className="font-semibold text-base">
            <Trans>Account per product</Trans>
          </h2>
          <Table label={t`Account per product`}>
            <TableHead>
              <tr>
                <Th>
                  <Trans>Product</Trans>
                </Th>
                <Th>
                  <Trans>Stripe account</Trans>
                </Th>
              </tr>
            </TableHead>
            <tbody>
              {(products.data ?? []).map((product) => (
                <ProductAssignment key={product.id} product={product} connections={usable} />
              ))}
            </tbody>
          </Table>
        </section>
      )}
      <KeyDialog
        open={keyFor !== undefined}
        connection={keyFor ?? null}
        onClose={() => setKeyFor(undefined)}
        onSaved={(saved) => setSecretKeyAccount(secretKeyAccountOf(saved))}
      />
      <DisconnectDialog connection={disconnecting} onClose={() => setDisconnecting(null)} />
    </>
  );
}
