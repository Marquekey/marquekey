import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import type { Permission } from "@marquekey/platform/roles";
import { PERMISSIONS } from "@marquekey/platform/roles";
import { fieldMessageOf } from "@marquekey/ui/api-error.ts";
import { Badge } from "@marquekey/ui/badge.tsx";
import { Button } from "@marquekey/ui/button.tsx";
import { ConfirmDialog } from "@marquekey/ui/confirm-dialog.tsx";
import { Dialog } from "@marquekey/ui/dialog.tsx";
import { Checkbox, Field, FormError, Input } from "@marquekey/ui/form.tsx";
import { formatDateOrNever } from "@marquekey/ui/format.ts";
import { PageHeader } from "@marquekey/ui/page-header.tsx";
import { useSingleFlight } from "@marquekey/ui/single-flight.ts";
import { Table, TableHead, TableRow, TableState, Td, Th } from "@marquekey/ui/table.tsx";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { KeyRound } from "lucide-react";
import { useId, useState } from "react";
import { api } from "../infra/api.ts";
import { canDo, useAllows } from "../infra/can.ts";
import { LoadMore } from "../infra/load-more.tsx";
import { useMode } from "../infra/mode.ts";
import { itemsOf } from "../infra/paged.ts";
import type { NavEntry } from "../infra/pages.ts";
import { useReauth } from "../infra/reauth.tsx";
import { SecretShownOnce } from "../infra/secret-shown-once.tsx";
import { useVendorRole } from "../infra/session.ts";
import { permissionsQuery } from "../permissions/permissions.queries.ts";
import { API_KEYS_KEY, type ApiKey, apiKeyLimitsQuery, apiKeysQuery } from "./api-keys.queries.ts";

export const route = "/developers/api-keys";

export const permission: Permission = "api_keys:manage";

export const nav: NavEntry = { section: "developers", label: msg`API keys`, icon: KeyRound };

const STATUS_TONE = { active: "success", expired: "warning", revoked: "neutral" } as const;

function CreateKeyDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { t } = useLingui();
  const [mode] = useMode();
  const role = useVendorRole();
  const canManage = useAllows("apiKeys.create");
  const withReauth = useReauth();
  const queryClient = useQueryClient();
  const nameId = useId();
  const [name, setName] = useState("");
  const [scopes, setScopes] = useState<string[]>([]);
  const [days, setDays] = useState("");
  const expiryId = useId();
  const limits = useQuery(apiKeyLimitsQuery);
  const maxDays = limits.data?.maxExpiresInDays ?? null;
  const catalog = useQuery(permissionsQuery);
  const create = useMutation({
    gcTime: 0,
    mutationFn: () =>
      withReauth(() =>
        api<{ secret: string }>("POST", "/v1/api-keys", {
          name,
          scopes,
          ...(days.trim() === "" ? {} : { expiresInDays: Number(days) }),
        }),
      ),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: API_KEYS_KEY }),
  });
  const once = useSingleFlight();
  const close = () => {
    setName("");
    setScopes([]);
    setDays("");
    create.reset();
    onClose();
  };
  return (
    <Dialog
      open={open}
      onClose={close}
      title={mode === "live" ? t`Create a live API key` : t`Create a test API key`}
      description={t`A key only gets the scopes your role allows in this mode. It never manages users, keys or settings.`}
    >
      {create.data ? (
        <div className="flex flex-col gap-4">
          <SecretShownOnce label={t`Your new API key`} value={create.data.secret} />
          <Button className="self-end" onClick={close}>
            <Trans>Done</Trans>
          </Button>
        </div>
      ) : (
        <form
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            once(() => create.mutateAsync());
          }}
        >
          <Field
            label={t`Name`}
            htmlFor={nameId}
            hint={t`Where the key is used, like "CI" or "billing service".`}
            error={fieldMessageOf(create.error, "name")}
          >
            <Input
              id={nameId}
              required
              maxLength={100}
              autoComplete="off"
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
          </Field>
          <Field
            label={t`Expires in (days)`}
            htmlFor={expiryId}
            error={fieldMessageOf(create.error, "expiresInDays")}
            hint={
              maxDays === null
                ? undefined
                : t`Empty means ${maxDays} days, the longest a key can last. The key stops working then.`
            }
          >
            <Input
              id={expiryId}
              type="number"
              inputMode="numeric"
              min={1}
              max={maxDays ?? undefined}
              autoComplete="off"
              placeholder={maxDays === null ? undefined : String(maxDays)}
              value={days}
              onChange={(event) => setDays(event.target.value)}
            />
          </Field>
          <fieldset className="flex flex-col gap-1">
            <legend className="mb-1 font-medium text-sm">
              <Trans>Scopes</Trans>
            </legend>
            <p className="mb-1 text-muted-foreground text-xs">
              <Trans>Pick at least one. Give the key only what it needs.</Trans>
            </p>
            <div className="grid gap-x-4 sm:grid-cols-2">
              {(catalog.data?.scopes ?? [])
                .filter(
                  (scope) =>
                    Object.hasOwn(PERMISSIONS, scope.permission) &&
                    canDo(role, mode, scope.permission as Permission, scope.access),
                )
                .map((scope) => (
                  <Checkbox
                    key={scope.name}
                    label={
                      <code translate="no" className="font-mono text-xs">
                        {scope.name}
                      </code>
                    }
                    checked={scopes.includes(scope.name)}
                    onChange={(event) =>
                      setScopes((current) =>
                        event.target.checked ? [...current, scope.name] : current.filter((name) => name !== scope.name),
                      )
                    }
                  />
                ))}
            </div>
          </fieldset>
          <FormError error={create.error} />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={close}>
              <Trans>Cancel</Trans>
            </Button>
            <Button type="submit" disabled={!canManage || scopes.length === 0} isLoading={create.isPending}>
              <Trans>Create key</Trans>
            </Button>
          </div>
        </form>
      )}
    </Dialog>
  );
}

export function Page() {
  const { t } = useLingui();
  const [mode] = useMode();
  const canCreate = useAllows("apiKeys.create");
  const canRevoke = useAllows("apiKeys.revoke");
  const queryClient = useQueryClient();
  const [isCreating, setIsCreating] = useState(false);
  const [revoking, setRevoking] = useState<ApiKey | null>(null);
  const keys = useInfiniteQuery(apiKeysQuery(mode));
  const revoke = useMutation({
    mutationFn: (key: ApiKey) => api("DELETE", `/v1/api-keys/${key.id}`),
    onSuccess: async () => {
      setRevoking(null);
      await queryClient.invalidateQueries({ queryKey: API_KEYS_KEY });
    },
  });
  const statusLabel = { active: t`Active`, expired: t`Expired`, revoked: t`Revoked` };
  const items = itemsOf(keys.data);

  return (
    <>
      <title>{t`API keys`}</title>
      <PageHeader
        icon={KeyRound}
        title={t`API keys`}
        description={
          mode === "live"
            ? t`Live keys start with mk_sk_live_ and change real customers and licenses.`
            : t`Test keys start with mk_sk_test_ and only see test data.`
        }
        actions={
          canCreate && (
            <Button onClick={() => setIsCreating(true)}>
              <Trans>Create key</Trans>
            </Button>
          )
        }
      />
      <Table label={t`API keys`}>
        <TableHead>
          <tr>
            <Th>
              <Trans>Name</Trans>
            </Th>
            <Th>
              <Trans>Key</Trans>
            </Th>
            <Th>
              <Trans>Scopes</Trans>
            </Th>
            <Th>
              <Trans>Last used</Trans>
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
            columns={6}
            isLoading={keys.isPending}
            error={keys.error}
            isEmpty={items.length === 0}
            emptyIcon={KeyRound}
            emptyTitle={t`No API keys in this mode`}
            emptyDescription={t`Create a key to call the API from your servers or your CI.`}
          />
          {items.map((key) => (
            <TableRow key={key.id}>
              <Td className="break-words font-medium">{key.name}</Td>
              <Td>
                <code translate="no" className="font-mono text-xs">
                  {key.keyPrefix}…
                </code>
              </Td>
              <Td className="max-w-64 text-muted-foreground text-xs">{key.scopes.join(", ")}</Td>
              <Td className="whitespace-nowrap">{formatDateOrNever(key.lastUsedAt)}</Td>
              <Td>
                <Badge tone={STATUS_TONE[key.status]} hasGlyph>
                  {statusLabel[key.status]}
                </Badge>
              </Td>
              <Td align="end">
                {canRevoke && key.status === "active" && (
                  <Button variant="ghost" size="sm" onClick={() => setRevoking(key)}>
                    <Trans>Revoke</Trans>
                  </Button>
                )}
              </Td>
            </TableRow>
          ))}
        </tbody>
      </Table>
      <LoadMore list={keys} />
      <CreateKeyDialog open={isCreating} onClose={() => setIsCreating(false)} />
      <ConfirmDialog
        open={revoking !== null}
        onClose={() => setRevoking(null)}
        title={t`Revoke ${revoking?.name ?? ""}?`}
        description={t`Requests with this key fail right away. This cannot be undone.`}
        confirmLabel={t`Revoke key`}
        onConfirm={() => revoking && revoke.mutate(revoking)}
        isPending={revoke.isPending}
        error={revoke.error}
      />
    </>
  );
}
