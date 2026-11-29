import { msg, plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import type { Permission } from "@marquekey/platform/roles";
import { fieldMessageOf } from "@marquekey/ui/api-error.ts";
import { Badge } from "@marquekey/ui/badge.tsx";
import { Button } from "@marquekey/ui/button.tsx";
import { ConfirmDialog } from "@marquekey/ui/confirm-dialog.tsx";
import { CopyField } from "@marquekey/ui/copy-button.tsx";
import { Dialog } from "@marquekey/ui/dialog.tsx";
import { Checkbox, Field, FormError } from "@marquekey/ui/form.tsx";
import { formatTimeOrNever } from "@marquekey/ui/format.ts";
import { PageHeader } from "@marquekey/ui/page-header.tsx";
import { type RowAction, RowActions } from "@marquekey/ui/row-actions.tsx";
import { Select } from "@marquekey/ui/select.tsx";
import { Table, TableHead, TableRow, TableState, Td, Th } from "@marquekey/ui/table.tsx";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus, Trash2, UsersRound } from "lucide-react";
import { type FormEvent, useId, useState } from "react";
import { EnterpriseGate } from "../../capabilities/capabilities.gate.tsx";
import { api } from "../../infra/api.ts";
import { LoadMore } from "../../infra/load-more.tsx";
import { itemsOf, useAllItems } from "../../infra/paged.ts";
import type { NavEntry } from "../../infra/pages.ts";
import { productsQuery } from "../../infra/product.queries.ts";
import { useVendorId } from "../../infra/product-scope.ts";
import { useReauth } from "../../infra/reauth.tsx";
import { SecretShownOnce } from "../../infra/secret-shown-once.tsx";
import { productListQuery } from "../../products/products.queries.ts";
import { roleLabel } from "../../roles/roles.labels.ts";
import { customRolesQuery, GRANT_ROLES, type GrantRole } from "../roles/roles.queries.ts";
import { ssoConnectionsQuery } from "../sso/sso.queries.ts";
import {
  type CreatedScimToken,
  EXPIRATIONS,
  SCIM_KEY,
  type ScimGroup,
  type ScimMapping,
  type ScimToken,
  type ScimTokens,
  scimGroupsQuery,
  TOKEN_STATUS_LABELS,
  TOKEN_STATUS_TONES,
} from "./scim.queries.ts";

export const route = "/organization/scim";

export const permission: Permission = "scim:manage";

export const nav: NavEntry = {
  section: "enterprise",
  label: msg`Directory sync`,
  icon: UsersRound,
  capability: "auth.sso",
};

function TokenRow({ token }: { token: ScimToken }) {
  const { t, i18n } = useLingui();
  const queryClient = useQueryClient();
  const withReauth = useReauth();
  const [isConfirming, setIsConfirming] = useState(false);
  const revoke = useMutation({
    mutationFn: () => withReauth(() => api("DELETE", `/v1/scim/tokens/${token.id}`)),
    onSuccess: async () => {
      setIsConfirming(false);
      await queryClient.invalidateQueries({ queryKey: SCIM_KEY });
    },
  });
  return (
    <TableRow>
      <Td>
        <p className="font-medium font-mono text-sm" translate="no">
          {token.prefix}…
        </p>
        <p className="text-muted-foreground text-xs">
          <Trans>For {token.connection.name}</Trans>
        </p>
      </Td>
      <Td>
        <Badge tone={TOKEN_STATUS_TONES[token.status]}>{i18n._(TOKEN_STATUS_LABELS[token.status])}</Badge>
      </Td>
      <Td className="hidden text-muted-foreground text-xs md:table-cell">
        <Trans>
          Created by {token.createdBy.email} on {formatTimeOrNever(token.createdAt)}
        </Trans>
      </Td>
      <Td className="hidden text-muted-foreground text-xs sm:table-cell">
        <Trans>Last used {formatTimeOrNever(token.lastUsedAt)}</Trans>
        <br />
        <Trans>Expires {formatTimeOrNever(token.expiresAt)}</Trans>
      </Td>
      <Td align="end">
        {token.status !== "revoked" && (
          <RowActions
            label={t`Actions for the token ${token.prefix}`}
            actions={[{ label: t`Revoke`, icon: Trash2, isDestructive: true, onSelect: () => setIsConfirming(true) }]}
          />
        )}
        <ConfirmDialog
          open={isConfirming}
          onClose={() => setIsConfirming(false)}
          title={t`Revoke this token?`}
          description={t`Your identity provider stops syncing people and groups until you give it a new token.`}
          confirmLabel={t`Revoke token`}
          onConfirm={() => revoke.mutate()}
        />
        <FormError error={revoke.error} />
      </Td>
    </TableRow>
  );
}

function TokenDialog({
  open,
  onClose,
  onCreated,
}: {
  open: boolean;
  onClose: () => void;
  onCreated: (c: CreatedScimToken) => void;
}) {
  const { t, i18n } = useLingui();
  const queryClient = useQueryClient();
  const withReauth = useReauth();
  const connections = useAllItems({ ...ssoConnectionsQuery, enabled: open });
  const { items } = connections;
  const ids = { connection: useId(), expires: useId() };
  const create = useMutation({
    mutationFn: (body: { ssoConnectionId: string; expiresInDays: number | null }) =>
      withReauth(() => api<CreatedScimToken>("POST", "/v1/scim/tokens", body)),
    onSuccess: async (created) => {
      onCreated(created);
      create.reset();
      onClose();
      await queryClient.invalidateQueries({ queryKey: SCIM_KEY });
    },
  });
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const expiration = String(form.get("expiration") ?? "never");
    create.mutate({
      ssoConnectionId: String(form.get("connection") ?? ""),
      expiresInDays: expiration === "never" ? null : Number(expiration),
    });
  }
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={t`New SCIM token`}
      description={t`The token only manages people whose email is in a verified domain of the chosen SSO connection. To rotate it, create a new one, set it in your identity provider and revoke the old one.`}
    >
      <form className="flex flex-col gap-4" onSubmit={submit}>
        {connections.complete && items.length === 0 ? (
          <p className="text-muted-foreground text-sm">
            <Trans>Create an SSO connection first. A token belongs to one.</Trans>
          </p>
        ) : (
          <>
            <Field
              label={t`SSO connection`}
              htmlFor={ids.connection}
              error={fieldMessageOf(create.error ?? connections.error, "ssoConnectionId")}
            >
              <Select id={ids.connection} name="connection" required>
                {items.map((connection) => (
                  <option key={connection.id} value={connection.id}>
                    {connection.name}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label={t`Expires`} htmlFor={ids.expires}>
              <Select id={ids.expires} name="expiration" defaultValue="never">
                {EXPIRATIONS.map((expiration) => (
                  <option key={expiration.value} value={expiration.value}>
                    {i18n._(expiration.label)}
                  </option>
                ))}
              </Select>
            </Field>
          </>
        )}
        <FormError error={create.error ?? connections.error} />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" onClick={onClose}>
            <Trans>Cancel</Trans>
          </Button>
          <Button type="submit" disabled={create.isPending || items.length === 0}>
            <Trans>Create token</Trans>
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function Tokens({ isLocked }: { isLocked: boolean }) {
  const { t } = useLingui();
  const tokens = useQuery({
    queryKey: [...SCIM_KEY, "tokens"],
    queryFn: () => api<ScimTokens>("GET", "/v1/scim/tokens"),
  });
  const [isCreating, setIsCreating] = useState(false);
  const [created, setCreated] = useState<CreatedScimToken | null>(null);
  const items = tokens.data?.items ?? [];
  return (
    <section className="flex flex-col gap-3" aria-labelledby="scim-tokens">
      <div className="flex items-center justify-between gap-3">
        <h2 id="scim-tokens" className="font-semibold text-lg">
          <Trans>Tokens</Trans>
        </h2>
        {!isLocked && (
          <Button onClick={() => setIsCreating(true)}>
            <Plus aria-hidden="true" />
            <Trans>New token</Trans>
          </Button>
        )}
      </div>
      {tokens.data && (
        <div className="flex flex-col gap-1.5">
          <p className="text-muted-foreground text-sm">
            <Trans>Set this base URL in your identity provider, with a token as the bearer secret.</Trans>
          </p>
          <CopyField value={tokens.data.baseUrl} label={t`Copy the SCIM base URL`} />
        </div>
      )}
      {created && (
        <SecretShownOnce
          label={t`Your new SCIM token`}
          value={created.token}
          description={<Trans>Copy it now into your identity provider. It is not shown again.</Trans>}
        />
      )}
      <Table label={t`SCIM tokens`}>
        <TableHead>
          <tr>
            <Th>
              <Trans>Token</Trans>
            </Th>
            <Th>
              <Trans>Status</Trans>
            </Th>
            <Th className="hidden md:table-cell">
              <Trans>Created</Trans>
            </Th>
            <Th className="hidden sm:table-cell">
              <Trans>Use</Trans>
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
            isLoading={tokens.isPending}
            error={tokens.error}
            isEmpty={items.length === 0}
            emptyIcon={UsersRound}
            emptyTitle={t`No tokens yet`}
            emptyDescription={t`Create a token so your identity provider can add and remove people.`}
          />
          {items.map((token) => (
            <TokenRow key={token.id} token={token} />
          ))}
        </tbody>
      </Table>
      <TokenDialog open={isCreating} onClose={() => setIsCreating(false)} onCreated={setCreated} />
    </section>
  );
}

function MappingDialog({ group, open, onClose }: { group: ScimGroup; open: boolean; onClose: () => void }) {
  const { t, i18n } = useLingui();
  const queryClient = useQueryClient();
  const withReauth = useReauth();
  const products = useQuery({ ...productsQuery(useVendorId()), enabled: open });
  const roles = useAllItems({ ...customRolesQuery(false), enabled: open });
  const ids = { scope: useId(), role: useId(), custom: useId() };
  const [scope, setScope] = useState<"vendor" | "products">("vendor");
  const [role, setRole] = useState<string>("viewer");
  const [productIds, setProductIds] = useState<string[]>([]);
  const productItems = products.data ?? [];
  const roleItems = roles.items;
  const save = useMutation({
    mutationFn: () => {
      const isCustom = role.startsWith("crl_");
      return withReauth(() =>
        api<ScimMapping>("POST", `/v1/scim/groups/${group.id}/mappings`, {
          ...(isCustom ? { customRoleId: role } : { role }),
          ...(scope === "products" ? { productIds } : {}),
        }),
      );
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: SCIM_KEY });
      close();
    },
  });
  function close() {
    save.reset();
    setScope("vendor");
    setRole("viewer");
    setProductIds([]);
    onClose();
  }
  const canSubmit = scope === "vendor" || productIds.length > 0;
  return (
    <Dialog
      open={open}
      onClose={close}
      title={t`Map ${group.displayName}`}
      description={t`Members of the group get this access. Someone in several groups gets the widest vendor role, never above admin. Owners are never changed.`}
    >
      <form
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          save.mutate();
        }}
      >
        <Field
          label={t`Applies to`}
          htmlFor={ids.scope}
          error={fieldMessageOf(save.error ?? products.error ?? roles.error, "productIds")}
        >
          <Select
            id={ids.scope}
            value={scope}
            onChange={(event) => {
              const next = event.target.value === "products" ? "products" : "vendor";
              setScope(next);
              if (next === "vendor" && role.startsWith("crl_")) {
                setRole("viewer");
              }
            }}
          >
            <option value="vendor">{t`The whole vendor`}</option>
            <option value="products">{t`Only some products`}</option>
          </Select>
        </Field>
        <Field
          label={t`Role`}
          htmlFor={ids.role}
          error={fieldMessageOf(save.error ?? products.error ?? roles.error, "role")}
        >
          <Select id={ids.role} value={role} onChange={(event) => setRole(event.target.value)}>
            {GRANT_ROLES.map((value: GrantRole) => (
              <option key={value} value={value}>
                {i18n._(roleLabel(value))}
              </option>
            ))}
            {scope === "products" &&
              roleItems.map((custom) => (
                <option key={custom.id} value={custom.id}>
                  {custom.name}
                </option>
              ))}
          </Select>
        </Field>
        {scope === "products" && (
          <fieldset className="flex flex-col gap-2">
            <legend className="font-medium text-sm">
              <Trans>Products</Trans>
            </legend>
            {productItems.map((product) => (
              <Checkbox
                key={product.id}
                label={product.name}
                checked={productIds.includes(product.id)}
                onChange={(event) =>
                  setProductIds((current) =>
                    event.target.checked ? [...current, product.id] : current.filter((id) => id !== product.id),
                  )
                }
              />
            ))}
            {products.isSuccess && productItems.length === 0 && (
              <p className="text-muted-foreground text-sm">
                <Trans>There are no products yet.</Trans>
              </p>
            )}
            <p className="text-muted-foreground text-xs">
              <Trans>Per-product access needs product roles in the license.</Trans>
            </p>
          </fieldset>
        )}
        <FormError error={save.error ?? products.error ?? roles.error} />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" onClick={close}>
            <Trans>Cancel</Trans>
          </Button>
          <Button type="submit" disabled={save.isPending || !canSubmit}>
            <Trans>Save mapping</Trans>
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function MappingLine({ mapping, productNames }: { mapping: ScimMapping; productNames: Map<string, string> }) {
  const { t, i18n } = useLingui();
  const queryClient = useQueryClient();
  const withReauth = useReauth();
  const [isConfirming, setIsConfirming] = useState(false);
  const remove = useMutation({
    mutationFn: () => withReauth(() => api("DELETE", `/v1/scim/mappings/${mapping.id}`)),
    onSuccess: async () => {
      setIsConfirming(false);
      await queryClient.invalidateQueries({ queryKey: SCIM_KEY });
    },
  });
  const role = mapping.customRoleName ?? (mapping.role ? i18n._(roleLabel(mapping.role)) : "");
  const where = mapping.productIds
    ? mapping.productIds.map((id) => productNames.get(id) ?? id).join(", ")
    : t`the whole vendor`;
  return (
    <li className="flex items-center justify-between gap-2 text-sm">
      <span>
        <Trans>
          {role} on {where}
        </Trans>
      </span>
      <Button
        variant="link"
        size="inline"
        aria-label={t`Remove the mapping ${role} on ${where}`}
        onClick={() => setIsConfirming(true)}
      >
        <Trans>Remove</Trans>
      </Button>
      <ConfirmDialog
        open={isConfirming}
        onClose={() => setIsConfirming(false)}
        title={t`Remove this mapping?`}
        description={t`The group keeps its members and loses this access.`}
        confirmLabel={t`Remove mapping`}
        onConfirm={() => remove.mutate()}
      />
      <FormError error={remove.error} />
    </li>
  );
}

function GroupRow({
  group,
  productNames,
  isLocked,
}: {
  group: ScimGroup;
  productNames: Map<string, string>;
  isLocked: boolean;
}) {
  const { t } = useLingui();
  const [isMapping, setIsMapping] = useState(false);
  const actions: RowAction[] = isLocked
    ? []
    : [{ label: t`Add mapping`, icon: Plus, onSelect: () => setIsMapping(true) }];
  return (
    <TableRow>
      <Td>
        <p className="font-medium">{group.displayName}</p>
        <p className="text-muted-foreground text-xs">
          <Trans>From {group.connection.name}</Trans>
        </p>
      </Td>
      <Td className="text-muted-foreground text-sm">
        {plural(group.memberCount, { one: "# member", other: "# members" })}
      </Td>
      <Td>
        {group.mappings.length === 0 ? (
          <span className="text-muted-foreground text-sm">
            <Trans>No access mapped</Trans>
          </span>
        ) : (
          <ul className="flex flex-col gap-1">
            {group.mappings.map((mapping) => (
              <MappingLine key={mapping.id} mapping={mapping} productNames={productNames} />
            ))}
          </ul>
        )}
      </Td>
      <Td align="end">
        {actions.length > 0 && <RowActions label={t`Actions for ${group.displayName}`} actions={actions} />}
        <MappingDialog group={group} open={isMapping} onClose={() => setIsMapping(false)} />
      </Td>
    </TableRow>
  );
}

function Groups({ isLocked }: { isLocked: boolean }) {
  const { t } = useLingui();
  const list = useInfiniteQuery(scimGroupsQuery);
  const products = useAllItems(productListQuery(true));
  const items = itemsOf(list.data);
  const productNames = new Map(products.items.map((product) => [product.id, product.name]));
  return (
    <section className="flex flex-col gap-3" aria-labelledby="scim-groups">
      <h2 id="scim-groups" className="font-semibold text-lg">
        <Trans>Groups</Trans>
      </h2>
      <p className="max-w-prose text-muted-foreground text-sm">
        <Trans>
          Groups arrive from your identity provider. Map each one to a role for the vendor or to roles on some products.
        </Trans>
      </p>
      <Table label={t`Directory groups`}>
        <TableHead>
          <tr>
            <Th>
              <Trans>Group</Trans>
            </Th>
            <Th>
              <Trans>Members</Trans>
            </Th>
            <Th>
              <Trans>Access</Trans>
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
            isLoading={list.isPending}
            error={list.error}
            isEmpty={items.length === 0}
            emptyIcon={UsersRound}
            emptyTitle={t`No groups yet`}
            emptyDescription={t`They appear when your identity provider pushes its first group.`}
          />
          {items.map((group) => (
            <GroupRow key={group.id} group={group} productNames={productNames} isLocked={isLocked} />
          ))}
        </tbody>
      </Table>
      <LoadMore list={list} />
    </section>
  );
}

export function Page() {
  const { t } = useLingui();
  return (
    <>
      <title>{t`Directory sync`}</title>
      <PageHeader
        icon={UsersRound}
        title={t`Directory sync`}
        description={t`Your identity provider adds people before their first sign-in, removes them when they leave and sets their access through groups.`}
      />
      <EnterpriseGate capability="auth.sso" feature={t`Directory sync`} keepWhenLocked>
        {(isLocked) => (
          <div className="flex flex-col gap-8">
            <Tokens isLocked={isLocked} />
            <Groups isLocked={isLocked} />
          </div>
        )}
      </EnterpriseGate>
    </>
  );
}
