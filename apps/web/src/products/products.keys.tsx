import { Trans, useLingui } from "@lingui/react/macro";
import { fieldMessageOf } from "@marquekey/ui/api-error.ts";
import { Badge } from "@marquekey/ui/badge.tsx";
import { Button } from "@marquekey/ui/button.tsx";
import { ConfirmDialog } from "@marquekey/ui/confirm-dialog.tsx";
import { CopyField } from "@marquekey/ui/copy-button.tsx";
import { Field, FormError, Input } from "@marquekey/ui/form.tsx";
import { formatDateOrNever } from "@marquekey/ui/format.ts";
import { ListCard } from "@marquekey/ui/list-card.tsx";
import { LoadingOrError } from "@marquekey/ui/page-state.tsx";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
import { api } from "../infra/api.ts";
import { useCan } from "../infra/can.ts";
import { CertificateBadge, CertificateDetails } from "../infra/certificate-state.tsx";
import {
  hostsQuery,
  type Mode,
  PRODUCTS_KEY,
  type Product,
  type ProductHost,
  type PublicRoot,
  publicKeysQuery,
} from "./products.queries.ts";

function ModeKey({
  mode,
  root,
  trustMode,
}: {
  mode: Mode;
  root: PublicRoot | null;
  trustMode: Product["modes"][number]["trustMode"] | undefined;
}) {
  const { t } = useLingui();
  const label = mode === "live" ? <Trans>Live</Trans> : <Trans>Test</Trans>;
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="font-medium text-sm">{label}</h3>
        {trustMode && (
          <Badge tone="neutral">{trustMode === "chain" ? <Trans>Chain of trust</Trans> : <Trans>Simple</Trans>}</Badge>
        )}
      </div>
      {root ? (
        <>
          <CopyField
            value={root.publicKey}
            label={mode === "live" ? t`Copy the live public key` : t`Copy the test public key`}
          />
          <p className="text-muted-foreground text-xs">
            <Trans>Embed this public key in your app so it can verify licenses offline.</Trans>
          </p>
        </>
      ) : (
        <p className="text-muted-foreground text-sm">
          <Trans>This mode has no root key yet.</Trans>
        </p>
      )}
    </div>
  );
}

export function PublicKeys({ product }: { product: Product }) {
  const { t } = useLingui();
  const keys = useQuery(publicKeysQuery(product.id));
  const trustOf = (mode: Mode) => product.modes.find((entry) => entry.mode === mode)?.trustMode;
  return (
    <ListCard
      title={t`Public keys`}
      description={t`One per mode. They are public: copy them into the apps you license.`}
    >
      {keys.data ? (
        <>
          <ModeKey mode="test" root={keys.data.test} trustMode={trustOf("test")} />
          <ModeKey mode="live" root={keys.data.live} trustMode={trustOf("live")} />
        </>
      ) : (
        <LoadingOrError error={keys.error} />
      )}
    </ListCard>
  );
}

function HostRow({ host, productId }: { host: ProductHost; productId: string }) {
  const { t } = useLingui();
  const canWrite = useCan("product_hosts:manage", "write", "mode", productId);
  const queryClient = useQueryClient();
  const refresh = () => queryClient.invalidateQueries({ queryKey: PRODUCTS_KEY });
  const check = useMutation({
    mutationFn: () => api("POST", `/v1/product-hosts/${host.id}/check`),
    onSuccess: refresh,
  });
  const [isRemoving, setIsRemoving] = useState(false);
  const remove = useMutation({
    mutationFn: () => api("DELETE", `/v1/product-hosts/${host.id}`),
    onSuccess: async () => {
      await refresh();
      setIsRemoving(false);
    },
  });
  return (
    <li className="flex flex-col gap-2 rounded-lg border p-3">
      <div className="flex flex-wrap items-center gap-2">
        <code translate="no" className="break-all font-mono text-sm">
          {host.host}
        </code>
        {host.status === "verified" && (
          <Badge tone="success" hasGlyph>
            <Trans>Verified</Trans>
          </Badge>
        )}
        {host.status === "pending" && (
          <Badge tone="warning" hasGlyph>
            <Trans>Pending</Trans>
          </Badge>
        )}
        {host.status === "alias" && (
          <Badge tone="neutral">
            <Trans>Alias</Trans>
          </Badge>
        )}
        <CertificateBadge certificate={host.certificate} />
        <span className="ml-auto flex gap-1">
          {canWrite && host.status === "pending" && (
            <Button size="sm" variant="outline" isLoading={check.isPending} onClick={() => check.mutate()}>
              <Trans>Check now</Trans>
            </Button>
          )}
          {canWrite && (
            <Button
              size="sm"
              variant="ghost"
              isLoading={remove.isPending && !isRemoving}
              onClick={() => (host.status === "verified" ? setIsRemoving(true) : remove.mutate())}
            >
              <Trans>Remove</Trans>
            </Button>
          )}
        </span>
      </div>
      {host.verificationRecord && host.status === "pending" && (
        <div className="flex flex-col gap-1.5">
          <p className="text-muted-foreground text-xs">
            <Trans>Add this TXT record to your DNS, then check again.</Trans>
          </p>
          <CopyField value={host.verificationRecord.name} />
          <CopyField value={host.verificationRecord.value} />
        </div>
      )}
      <CertificateDetails certificate={host.certificate} />
      <ConfirmDialog
        open={isRemoving}
        onClose={() => setIsRemoving(false)}
        title={t`Remove this host?`}
        description={t`Licenses that activate from this host stop being accepted once their document expires.`}
        confirmLabel={t`Remove host`}
        onConfirm={() => remove.mutate()}
        isPending={remove.isPending}
        error={remove.error}
      />
      <p className="text-muted-foreground text-xs">
        <Trans>Last checked: {formatDateOrNever(host.lastCheckedAt)}</Trans>
      </p>
      <FormError error={check.error ?? remove.error} />
    </li>
  );
}

function HostList({
  hosts,
  error,
  productId,
}: {
  hosts: ProductHost[] | undefined;
  error: unknown;
  productId: string;
}) {
  if (!hosts) {
    return <LoadingOrError error={error} />;
  }
  if (hosts.length === 0) {
    return (
      <p className="text-muted-foreground text-sm">
        <Trans>No hosts yet. Without one, apps use the address of this server.</Trans>
      </p>
    );
  }
  return (
    <ul className="flex flex-col gap-2">
      {hosts.map((item) => (
        <HostRow key={item.id} host={item} productId={productId} />
      ))}
    </ul>
  );
}

export function Hosts({ productId }: { productId: string }) {
  const { t } = useLingui();
  const canWrite = useCan("product_hosts:manage", "write", "mode", productId);
  const queryClient = useQueryClient();
  const hostId = useId();
  const hosts = useQuery(hostsQuery(productId));
  const [host, setHost] = useState("");
  const add = useMutation({
    mutationFn: () => api("POST", `/v1/products/${productId}/hosts`, { host: host.trim() }),
    onSuccess: async () => {
      setHost("");
      await queryClient.invalidateQueries({ queryKey: PRODUCTS_KEY });
    },
  });
  return (
    <ListCard
      title={t`Hosts`}
      description={t`The domains where your apps reach this server, like licenses.example.com. Verify each one with a TXT record.`}
    >
      <HostList hosts={hosts.data?.data} error={hosts.error} productId={productId} />
      {canWrite && (
        <form
          className="flex flex-col gap-3 sm:flex-row sm:items-end"
          onSubmit={(event) => {
            event.preventDefault();
            add.mutate();
          }}
        >
          <div className="flex-1">
            <Field label={t`Add a host`} htmlFor={hostId} error={fieldMessageOf(add.error, "host")}>
              <Input
                id={hostId}
                required
                maxLength={253}
                autoComplete="off"
                spellCheck={false}
                placeholder="licenses.example.com"
                value={host}
                onChange={(e) => setHost(e.target.value)}
              />
            </Field>
          </div>
          <Button type="submit" isLoading={add.isPending}>
            <Trans>Add host</Trans>
          </Button>
        </form>
      )}
      <FormError error={add.error} />
    </ListCard>
  );
}
