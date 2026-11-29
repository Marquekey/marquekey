import { msg, plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import type { AccessLevel, Permission } from "@marquekey/platform/roles";
import { fieldMessageOf } from "@marquekey/ui/api-error.ts";
import { Badge } from "@marquekey/ui/badge.tsx";
import { Button } from "@marquekey/ui/button.tsx";
import { ConfirmDialog } from "@marquekey/ui/confirm-dialog.tsx";
import { Dialog } from "@marquekey/ui/dialog.tsx";
import { Field, FormError, Input, Notice } from "@marquekey/ui/form.tsx";
import { ListCard } from "@marquekey/ui/list-card.tsx";
import { PageHeader } from "@marquekey/ui/page-header.tsx";
import { type RowAction, RowActions } from "@marquekey/ui/row-actions.tsx";
import { Select } from "@marquekey/ui/select.tsx";
import { Table, TableHead, TableRow, TableState, Td, Th } from "@marquekey/ui/table.tsx";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Archive, Pencil, Plus, ShieldCheck, Trash2 } from "lucide-react";
import { useId, useState } from "react";
import { apiKeysQuery } from "../../api-keys/api-keys.queries.ts";
import { EnterpriseGate } from "../../capabilities/capabilities.gate.tsx";
import { api } from "../../infra/api.ts";
import { LoadMore } from "../../infra/load-more.tsx";
import { useMode } from "../../infra/mode.ts";
import { itemsOf, useAllItems } from "../../infra/paged.ts";
import type { NavEntry } from "../../infra/pages.ts";
import { productsQuery } from "../../infra/product.queries.ts";
import { useVendorId } from "../../infra/product-scope.ts";
import { permissionsQuery } from "../../permissions/permissions.queries.ts";
import { productListQuery } from "../../products/products.queries.ts";
import { roleLabel } from "../../roles/roles.labels.ts";
import { usersQuery } from "../../users/users.queries.ts";
import { scimGroupsQuery } from "../scim/scim.queries.ts";
import {
  type CustomRole,
  customRolesQuery,
  GRANT_ROLES,
  GRANTS_KEY,
  type GrantRole,
  grantedCount,
  grantsQuery,
  LEVEL_LABELS,
  LEVELS,
  type Levels,
  noLevels,
  PERMISSION_LABELS,
  PRODUCT_PERMISSIONS,
  type ProductGrant,
  ROLES_KEY,
  SUBJECT_KINDS,
  SUBJECT_LABELS,
  type SubjectKind,
} from "./roles.queries.ts";

export const route = "/organization/product-access";

export const permission: Permission = "roles:manage";

export const nav: NavEntry = {
  section: "enterprise",
  label: msg`Roles and product access`,
  icon: ShieldCheck,
  capability: "auth.productRoles",
};

function LevelPicker({
  levels,
  onChange,
}: {
  levels: Levels;
  onChange: (permission: keyof Levels, level: AccessLevel) => void;
}) {
  const { t, i18n } = useLingui();
  const groupId = useId();
  return (
    <fieldset className="flex flex-col gap-1">
      <legend className="mb-2 font-medium text-sm">
        <Trans>Permissions on each granted product</Trans>
      </legend>
      <p className="mb-2 text-muted-foreground text-xs">
        <Trans>Test gives full access in test mode and read access in live.</Trans>
      </p>
      <div className="flex flex-col divide-y divide-border rounded-md border border-border">
        {PRODUCT_PERMISSIONS.map((permission) => {
          const label = i18n._(PERMISSION_LABELS[permission]);
          return (
            <div
              key={permission}
              role="radiogroup"
              aria-label={label}
              className="flex flex-col gap-2 px-3 py-2 sm:flex-row sm:items-center sm:justify-between"
            >
              <span className="text-sm">{label}</span>
              <div className="inline-flex shrink-0 rounded-md border border-border p-0.5">
                {LEVELS.map((level) => {
                  const id = `${groupId}-${permission}-${level}`;
                  const isChecked = levels[permission] === level;
                  return (
                    <label
                      key={level}
                      htmlFor={id}
                      className={`inline-flex min-h-8 cursor-pointer items-center rounded px-2.5 text-xs has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring ${
                        isChecked ? "bg-foreground text-background" : "text-muted-foreground hover:text-foreground"
                      }`}
                    >
                      <input
                        id={id}
                        type="radio"
                        className="sr-only"
                        name={`${groupId}-${permission}`}
                        checked={isChecked}
                        onChange={() => onChange(permission, level)}
                        aria-label={t`${label}: ${i18n._(LEVEL_LABELS[level])}`}
                      />
                      {i18n._(LEVEL_LABELS[level])}
                    </label>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>
    </fieldset>
  );
}

function RoleDialog({ role, open, onClose }: { role: CustomRole | null; open: boolean; onClose: () => void }) {
  const { t, i18n } = useLingui();
  const queryClient = useQueryClient();
  const ids = { name: useId(), description: useId(), start: useId() };
  const catalog = useQuery({ ...permissionsQuery, enabled: open });
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [levels, setLevels] = useState<Levels>(noLevels);
  const [seed, setSeed] = useState<string | null>(null);
  const key = role?.id ?? "new";
  if (open && seed !== key) {
    setSeed(key);
    setName(role?.name ?? "");
    setDescription(role?.description ?? "");
    setLevels(role ? { ...role.permissions } : noLevels());
  }
  const save = useMutation({
    mutationFn: () => {
      const body = { name: name.trim(), description: description.trim() || null, permissions: levels };
      return role ? api("PATCH", `/v1/roles/${role.id}`, body) : api("POST", "/v1/roles", body);
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ROLES_KEY });
      close();
    },
  });
  function close() {
    setSeed(null);
    save.reset();
    onClose();
  }
  const startFrom = (value: string) => {
    const preset = catalog.data?.grantPresets.find((entry) => entry.role === value);
    if (preset) {
      setLevels(
        Object.fromEntries(
          PRODUCT_PERMISSIONS.map((permission) => [permission, preset.levels[permission] ?? "none"]),
        ) as Levels,
      );
    }
  };
  return (
    <Dialog
      open={open}
      onClose={close}
      title={role ? t`Edit ${role.name}` : t`New role`}
      description={
        role && role.grantCount > 0
          ? t`${plural(role.grantCount, { one: "# grant uses", other: "# grants use" })} this role. Changes apply to them right away.`
          : t`A role sets what someone can do on the products you grant it on.`
      }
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
            maxLength={64}
            autoComplete="off"
            placeholder={t`Renewals desk`}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </Field>
        <Field label={t`Description`} htmlFor={ids.description} error={fieldMessageOf(save.error, "description")}>
          <Input
            id={ids.description}
            maxLength={280}
            autoComplete="off"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
          />
        </Field>
        <Field label={t`Start from a fixed role`} htmlFor={ids.start}>
          <Select id={ids.start} defaultValue="" onChange={(e) => startFrom(e.target.value)}>
            <option value="">{t`Choose a role`}</option>
            {GRANT_ROLES.map((grantRole) => (
              <option key={grantRole} value={grantRole}>
                {i18n._(roleLabel(grantRole))}
              </option>
            ))}
          </Select>
        </Field>
        <LevelPicker
          levels={levels}
          onChange={(permission, level) => setLevels((current) => ({ ...current, [permission]: level }))}
        />
        <FormError error={save.error} />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" onClick={close}>
            <Trans>Cancel</Trans>
          </Button>
          <Button type="submit" isLoading={save.isPending} disabled={grantedCount(levels) === 0}>
            {role ? <Trans>Save role</Trans> : <Trans>Create role</Trans>}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

export function GrantDialog({ open, onClose, roles }: { open: boolean; onClose: () => void; roles: CustomRole[] }) {
  const { t, i18n } = useLingui();
  const queryClient = useQueryClient();
  const ids = { kind: useId(), subject: useId(), product: useId(), role: useId() };
  const [kind, setKind] = useState<SubjectKind>("user");
  const [subjectId, setSubjectId] = useState("");
  const [productId, setProductId] = useState("");
  const [roleChoice, setRoleChoice] = useState("sales");
  const products = useQuery({ ...productsQuery(useVendorId()), enabled: open });
  const users = useAllItems({ ...usersQuery, enabled: open && kind === "user" });
  const [mode] = useMode();
  const keys = useAllItems({ ...apiKeysQuery(mode), enabled: open && kind === "api_key" });
  const groups = useAllItems({ ...scimGroupsQuery, enabled: open && kind === "scim_group" });
  const people = users.items.filter((user) => user.role !== "owner");
  const apiKeys = keys.items.filter((key) => key.status === "active");
  const activeRoles = roles.filter((role) => role.archivedAt === null);
  const subjectLabels: Record<SubjectKind, string> = { user: t`Person`, api_key: t`API key`, scim_group: t`Group` };
  const subjectPrompts: Record<SubjectKind, string> = {
    user: t`Choose a person`,
    api_key: t`Choose an API key`,
    scim_group: t`Choose a directory group`,
  };
  const isFixed = (GRANT_ROLES as readonly string[]).includes(roleChoice);
  const save = useMutation({
    mutationFn: () =>
      api("POST", "/v1/product-grants", {
        subjectKind: kind,
        subjectId: subjectId.trim(),
        productId,
        ...(isFixed ? { role: roleChoice as GrantRole } : { customRoleId: roleChoice }),
      }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: GRANTS_KEY });
      await queryClient.invalidateQueries({ queryKey: ROLES_KEY });
      close();
    },
  });
  function close() {
    setSubjectId("");
    setProductId("");
    setRoleChoice("sales");
    save.reset();
    onClose();
  }
  return (
    <Dialog
      open={open}
      onClose={close}
      title={t`Grant access to a product`}
      description={t`On this product the grant replaces the vendor role of the subject. Everywhere else the vendor role still applies.`}
    >
      <form
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          save.mutate();
        }}
      >
        <Field label={t`Who`} htmlFor={ids.kind} error={fieldMessageOf(save.error, "subjectKind")}>
          <Select
            id={ids.kind}
            value={kind}
            onChange={(e) => {
              const next = e.target.value as SubjectKind;
              setKind(next);
              setSubjectId("");
              if (next === "api_key" && !isFixed) {
                setRoleChoice("viewer");
              }
            }}
          >
            {SUBJECT_KINDS.map((subjectKind) => (
              <option key={subjectKind} value={subjectKind}>
                {i18n._(SUBJECT_LABELS[subjectKind])}
              </option>
            ))}
          </Select>
        </Field>
        <Field label={subjectLabels[kind]} htmlFor={ids.subject} error={fieldMessageOf(save.error, "subjectId")}>
          <Select id={ids.subject} required value={subjectId} onChange={(e) => setSubjectId(e.target.value)}>
            <option value="">{subjectPrompts[kind]}</option>
            {kind === "user" &&
              people.map((user) => (
                <option key={user.userId} value={user.userId}>
                  {`${user.name} (${user.email})`}
                </option>
              ))}
            {kind === "api_key" &&
              apiKeys.map((key) => (
                <option key={key.id} value={key.id}>
                  {`${key.name} (${key.keyPrefix}…)`}
                </option>
              ))}
            {kind === "scim_group" &&
              groups.items.map((group) => (
                <option key={group.id} value={group.id}>
                  {group.displayName}
                </option>
              ))}
          </Select>
        </Field>
        <Field label={t`Product`} htmlFor={ids.product} error={fieldMessageOf(save.error, "productId")}>
          <Select id={ids.product} required value={productId} onChange={(e) => setProductId(e.target.value)}>
            <option value="">{t`Choose a product`}</option>
            {(products.data ?? []).map((product) => (
              <option key={product.id} value={product.id}>
                {product.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field label={t`Role on this product`} htmlFor={ids.role} error={fieldMessageOf(save.error, "role")}>
          <Select id={ids.role} value={roleChoice} onChange={(e) => setRoleChoice(e.target.value)}>
            <optgroup label={t`Fixed roles`}>
              {GRANT_ROLES.map((grantRole) => (
                <option key={grantRole} value={grantRole}>
                  {i18n._(roleLabel(grantRole))}
                </option>
              ))}
            </optgroup>
            {kind !== "api_key" && activeRoles.length > 0 && (
              <optgroup label={t`Your roles`}>
                {activeRoles.map((role) => (
                  <option key={role.id} value={role.id}>
                    {role.name}
                  </option>
                ))}
              </optgroup>
            )}
          </Select>
        </Field>
        {kind === "api_key" && (
          <Notice tone="info">
            <Trans>An API key takes a fixed role only, and it never goes beyond its scopes.</Trans>
          </Notice>
        )}
        <FormError error={save.error} />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" onClick={close}>
            <Trans>Cancel</Trans>
          </Button>
          <Button type="submit" isLoading={save.isPending} disabled={subjectId.trim() === "" || productId === ""}>
            <Trans>Grant access</Trans>
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function RoleRow({ role, isEditable, onEdit }: { role: CustomRole; isEditable: boolean; onEdit: () => void }) {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const [isArchiving, setIsArchiving] = useState(false);
  const archive = useMutation({
    mutationFn: () => api("POST", `/v1/roles/${role.id}/archive`),
    onSuccess: async () => {
      setIsArchiving(false);
      await queryClient.invalidateQueries({ queryKey: ROLES_KEY });
    },
  });
  const isArchived = role.archivedAt !== null;
  const actions: RowAction[] = [
    ...(isEditable && !isArchived ? [{ label: t`Edit`, icon: Pencil, onSelect: onEdit }] : []),
    ...(isArchived
      ? []
      : [{ label: t`Archive`, icon: Archive, isDestructive: true, onSelect: () => setIsArchiving(true) }]),
  ];
  const count = grantedCount(role.permissions);
  return (
    <TableRow>
      <Td className="max-w-72">
        <span className="flex flex-wrap items-center gap-2 font-medium">
          {role.name}
          {isArchived && (
            <Badge tone="neutral">
              <Trans>Archived</Trans>
            </Badge>
          )}
        </span>
        {role.description && <span className="block text-muted-foreground text-xs">{role.description}</span>}
      </Td>
      <Td className="text-muted-foreground text-xs">
        {plural(count, { one: "# permission", other: "# permissions" })}
      </Td>
      <Td className="hidden text-muted-foreground text-xs sm:table-cell">
        {role.grantCount === 0 ? t`Not used` : plural(role.grantCount, { one: "# grant", other: "# grants" })}
      </Td>
      <Td align="end">
        {actions.length > 0 && <RowActions label={t`Actions for ${role.name}`} actions={actions} />}
        <ConfirmDialog
          open={isArchiving}
          onClose={() => setIsArchiving(false)}
          title={t`Archive ${role.name}?`}
          description={t`Its grants stay and stop giving permissions on their products. You cannot edit an archived role.`}
          confirmLabel={t`Archive role`}
          onConfirm={() => archive.mutate()}
          isPending={archive.isPending}
          error={archive.error}
        />
      </Td>
    </TableRow>
  );
}

function GrantRow({
  grant,
  productName,
  subjectName,
}: {
  grant: ProductGrant;
  productName: string;
  subjectName: string;
}) {
  const { t, i18n } = useLingui();
  const queryClient = useQueryClient();
  const [isRemoving, setIsRemoving] = useState(false);
  const remove = useMutation({
    mutationFn: () => api("DELETE", `/v1/product-grants/${grant.id}`),
    onSuccess: async () => {
      setIsRemoving(false);
      await queryClient.invalidateQueries({ queryKey: GRANTS_KEY });
      await queryClient.invalidateQueries({ queryKey: ROLES_KEY });
    },
  });
  const roleName = grant.role ? i18n._(roleLabel(grant.role)) : (grant.customRoleName ?? "");
  return (
    <TableRow>
      <Td className="max-w-64">
        <span className="block break-words">{subjectName}</span>
        <span className="block text-muted-foreground text-xs">{i18n._(SUBJECT_LABELS[grant.subjectKind])}</span>
      </Td>
      <Td>{productName}</Td>
      <Td>
        {roleName}
        {grant.customRoleId && (
          <span className="block text-muted-foreground text-xs">
            <Trans>Your role</Trans>
          </span>
        )}
      </Td>
      <Td align="end">
        <RowActions
          label={t`Actions for the grant of ${subjectName}`}
          actions={[{ label: t`Remove`, icon: Trash2, isDestructive: true, onSelect: () => setIsRemoving(true) }]}
        />
        <ConfirmDialog
          open={isRemoving}
          onClose={() => setIsRemoving(false)}
          title={t`Remove this grant?`}
          description={t`${subjectName} goes back to the vendor role on ${productName}. A member with no access loses this product.`}
          confirmLabel={t`Remove grant`}
          onConfirm={() => remove.mutate()}
          isPending={remove.isPending}
          error={remove.error}
        />
      </Td>
    </TableRow>
  );
}

function RolesAndGrants({ isEditable }: { isEditable: boolean }) {
  const { t } = useLingui();
  const [showArchived, setShowArchived] = useState(false);
  const roles = useInfiniteQuery(customRolesQuery(showArchived));
  const grants = useInfiniteQuery(grantsQuery);
  const products = useAllItems(productListQuery(true));
  const users = useAllItems(usersQuery);
  const [mode] = useMode();
  const hasKeyGrants = itemsOf(grants.data).some((grant) => grant.subjectKind === "api_key");
  const hasGroupGrants = itemsOf(grants.data).some((grant) => grant.subjectKind === "scim_group");
  const keys = useAllItems({ ...apiKeysQuery(mode), enabled: hasKeyGrants });
  const groups = useAllItems({ ...scimGroupsQuery, enabled: hasGroupGrants });
  const [editing, setEditing] = useState<CustomRole | null | undefined>(undefined);
  const [isGranting, setIsGranting] = useState(false);
  const roleItems = itemsOf(roles.data);
  const grantItems = itemsOf(grants.data);
  const productNames = new Map(products.items.map((product) => [product.id, product.name]));
  const subjectNames = new Map<string, string>([
    ...users.items.map((user): [string, string] => [`user:${user.userId}`, user.name || user.email]),
    ...keys.items.map((key): [string, string] => [`api_key:${key.id}`, key.name]),
    ...groups.items.map((group): [string, string] => [`scim_group:${group.id}`, group.displayName]),
  ]);
  return (
    <>
      <PageHeader
        icon={ShieldCheck}
        title={t`Roles and product access`}
        description={t`Give people, directory groups and API keys a role on one product at a time, with a fixed role or one of your own.`}
        actions={
          isEditable && (
            <Button onClick={() => setIsGranting(true)}>
              <Plus />
              <Trans>Grant access</Trans>
            </Button>
          )
        }
      />
      {!isEditable && (
        <Notice tone="warning">
          <Trans>
            Your license does not include product access. Existing grants and roles keep limiting who can do what; you
            can remove grants and archive roles, but not create or edit them.
          </Trans>
        </Notice>
      )}
      <div className="mt-6 flex flex-col gap-6">
        <ListCard
          title={t`Product access`}
          description={t`A member with the No access role sees only the products granted here.`}
        >
          <Table label={t`Product access`}>
            <TableHead>
              <tr>
                <Th>
                  <Trans>Who</Trans>
                </Th>
                <Th>
                  <Trans>Product</Trans>
                </Th>
                <Th>
                  <Trans>Role</Trans>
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
                isLoading={grants.isPending}
                error={grants.error}
                isEmpty={grantItems.length === 0}
                emptyIcon={ShieldCheck}
                emptyTitle={t`Nobody has product access yet`}
                emptyDescription={t`Everyone works with their vendor role on every product until you grant access here.`}
              />
              {grantItems.map((grant) => (
                <GrantRow
                  key={grant.id}
                  grant={grant}
                  productName={productNames.get(grant.productId) ?? grant.productId}
                  subjectName={subjectNames.get(`${grant.subjectKind}:${grant.subjectId}`) ?? grant.subjectId}
                />
              ))}
            </tbody>
          </Table>
          <LoadMore list={grants} />
        </ListCard>
        <ListCard
          title={t`Your roles`}
          description={t`Fixed roles cover most teams. Create a role when a product needs a different mix of permissions.`}
          action={
            <div className="flex flex-wrap items-center gap-2">
              <Button variant="outline" onClick={() => setShowArchived((current) => !current)}>
                {showArchived ? <Trans>Hide archived</Trans> : <Trans>Show archived</Trans>}
              </Button>
              {isEditable && (
                <Button variant="outline" onClick={() => setEditing(null)}>
                  <Plus />
                  <Trans>New role</Trans>
                </Button>
              )}
            </div>
          }
        >
          <Table label={t`Your roles`}>
            <TableHead>
              <tr>
                <Th>
                  <Trans>Role</Trans>
                </Th>
                <Th>
                  <Trans>Permissions</Trans>
                </Th>
                <Th className="hidden sm:table-cell">
                  <Trans>Usage</Trans>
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
                isLoading={roles.isPending}
                error={roles.error}
                isEmpty={roleItems.length === 0}
                emptyIcon={ShieldCheck}
                emptyTitle={t`No roles of your own`}
                emptyDescription={t`Grants can use the fixed roles: Admin, Developer, Sales, Support and Viewer.`}
              />
              {roleItems.map((role) => (
                <RoleRow key={role.id} role={role} isEditable={isEditable} onEdit={() => setEditing(role)} />
              ))}
            </tbody>
          </Table>
          <LoadMore list={roles} />
        </ListCard>
      </div>
      {isEditable && (
        <>
          <RoleDialog role={editing ?? null} open={editing !== undefined} onClose={() => setEditing(undefined)} />
          <GrantDialog open={isGranting} onClose={() => setIsGranting(false)} roles={roleItems} />
        </>
      )}
    </>
  );
}

export function Page() {
  const { t } = useLingui();
  const grants = useInfiniteQuery(grantsQuery);
  const roles = useInfiniteQuery(customRolesQuery(true));
  const hasData = itemsOf(grants.data).length + itemsOf(roles.data).length > 0;
  return (
    <>
      <title>{t`Roles and product access`}</title>
      <EnterpriseGate
        capability="auth.productRoles"
        feature={t`Product access and custom roles`}
        keepWhenLocked={hasData}
      >
        {(isLocked) => <RolesAndGrants isEditable={!isLocked} />}
      </EnterpriseGate>
    </>
  );
}
