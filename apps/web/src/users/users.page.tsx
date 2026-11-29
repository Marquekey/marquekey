import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import type { Permission } from "@marquekey/platform/roles";
import { fieldMessageOf } from "@marquekey/ui/api-error.ts";
import { Badge } from "@marquekey/ui/badge.tsx";
import { Button } from "@marquekey/ui/button.tsx";
import { ConfirmButton, ConfirmDialog } from "@marquekey/ui/confirm-dialog.tsx";
import { Dialog } from "@marquekey/ui/dialog.tsx";
import { Field, FormError, Input } from "@marquekey/ui/form.tsx";
import { formatDate } from "@marquekey/ui/format.ts";
import { PageHeader } from "@marquekey/ui/page-header.tsx";
import { Select } from "@marquekey/ui/select.tsx";
import { useSingleFlight } from "@marquekey/ui/single-flight.ts";
import { Table, TableHead, TableRow, TableState, Td, Th } from "@marquekey/ui/table.tsx";
import { useInfiniteQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Users } from "lucide-react";
import { useId, useState } from "react";
import { usePlanFull } from "../billing/billing.room.ts";
import { useCapabilityGate } from "../capabilities/capabilities.gate.tsx";
import { api } from "../infra/api.ts";
import { LinkButton } from "../infra/link-button.tsx";
import { LiveWrites } from "../infra/live-writes.tsx";
import { LoadMore } from "../infra/load-more.tsx";
import { itemsOf } from "../infra/paged.ts";
import type { NavEntry } from "../infra/pages.ts";
import { useReauth } from "../infra/reauth.tsx";
import { meQuery, type Role, useMe, useVendorRole } from "../infra/session.ts";
import { INVITATIONS_KEY, invitationsQuery, inviteUser } from "../invitations/invitations.queries.ts";
import { ASSIGNABLE_ROLES, roleLabel } from "../roles/roles.labels.ts";
import { USERS_KEY, usersQuery, type VendorUser } from "./users.queries.ts";

export const route = "/organization/users";

export const permission: Permission = "users:manage";

export const nav: NavEntry = { section: "organization", label: msg`Users`, icon: Users };

function RoleSelect({
  id,
  value,
  onChange,
  label,
  current,
}: {
  id?: string;
  value: Role;
  onChange: (role: Role) => void;
  label?: string;
  current?: Role;
}) {
  const { i18n } = useLingui();
  const myRole = useVendorRole();
  const isProductRolesLocked = useCapabilityGate("auth.productRoles").isLocked;
  const options = ASSIGNABLE_ROLES.filter((role) => role !== "none" || !isProductRolesLocked || current === "none");
  return (
    <Select id={id} aria-label={label} value={value} onChange={(event) => onChange(event.target.value as Role)}>
      {options.map((role) => (
        <option key={role} value={role} disabled={role === "owner" && myRole !== "owner"}>
          {i18n._(roleLabel(role))}
        </option>
      ))}
    </Select>
  );
}

function RoleCell({
  value,
  label,
  isPending,
  onSave,
}: {
  value: Role;
  label: string;
  isPending: boolean;
  onSave: (role: Role) => void;
}) {
  const [draft, setDraft] = useState(value);
  const current = draft === value || !ASSIGNABLE_ROLES.includes(draft) ? value : draft;
  return (
    <span className="flex items-center gap-2">
      <RoleSelect value={current} current={value} label={label} onChange={setDraft} />
      {current !== value && (
        <Button size="sm" isLoading={isPending} onClick={() => onSave(current)}>
          <Trans>Save</Trans>
        </Button>
      )}
    </span>
  );
}

function SecondFactor({ user }: { user: VendorUser }) {
  if (user.twoFactorEnabled) {
    return (
      <Badge tone="success" hasGlyph>
        <Trans>Authenticator app</Trans>
      </Badge>
    );
  }
  if (user.hasPasskey) {
    return (
      <Badge tone="success" hasGlyph>
        <Trans>Passkey</Trans>
      </Badge>
    );
  }
  return (
    <Badge tone="warning" hasGlyph>
      <Trans>Not set up</Trans>
    </Badge>
  );
}

function InviteDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const withReauth = useReauth();
  const emailId = useId();
  const roleId = useId();
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<Role>("developer");
  const invite = useMutation({
    mutationFn: () => inviteUser(withReauth, { email, role }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: INVITATIONS_KEY });
      setEmail("");
      onClose();
    },
  });
  const once = useSingleFlight();
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={t`Invite a person`}
      description={t`They get an email with a link that works once.`}
    >
      <form
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          once(() => invite.mutateAsync());
        }}
      >
        <Field label={t`Email`} htmlFor={emailId} error={fieldMessageOf(invite.error, "email")}>
          <Input
            id={emailId}
            type="email"
            required
            maxLength={320}
            spellCheck={false}
            autoComplete="off"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
          />
        </Field>
        <Field label={t`Role`} htmlFor={roleId} error={fieldMessageOf(invite.error, "role")}>
          <RoleSelect id={roleId} value={role} onChange={setRole} />
        </Field>
        <FormError error={invite.error} />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" onClick={onClose}>
            <Trans>Cancel</Trans>
          </Button>
          <Button type="submit" isLoading={invite.isPending}>
            <Trans>Send invitation</Trans>
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function InvitationsTable() {
  const { t, i18n } = useLingui();
  const queryClient = useQueryClient();
  const invitations = useInfiniteQuery(invitationsQuery);
  const revoke = useMutation({
    mutationFn: (id: string) => api("DELETE", `/v1/invitations/${id}`),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: INVITATIONS_KEY }),
  });
  const items = itemsOf(invitations.data);
  if (items.length === 0) {
    return null;
  }
  return (
    <section className="mt-8 flex flex-col gap-3">
      <h2 className="font-semibold">
        <Trans>Pending invitations</Trans>
      </h2>
      <Table label={t`Pending invitations`}>
        <TableHead>
          <tr>
            <Th>
              <Trans>Email</Trans>
            </Th>
            <Th>
              <Trans>Role</Trans>
            </Th>
            <Th>
              <Trans>Expires</Trans>
            </Th>
            <Th align="end">
              <span className="sr-only">
                <Trans>Actions</Trans>
              </span>
            </Th>
          </tr>
        </TableHead>
        <tbody>
          {items.map((invitation) => (
            <TableRow key={invitation.id}>
              <Td className="break-all">{invitation.email}</Td>
              <Td>{i18n._(roleLabel(invitation.role))}</Td>
              <Td className="whitespace-nowrap">{formatDate(invitation.expiresAt)}</Td>
              <Td align="end">
                <ConfirmButton
                  variant="ghost"
                  size="sm"
                  title={t`Revoke the invitation of ${invitation.email}?`}
                  description={t`The link in their email stops working.`}
                  confirmLabel={t`Revoke invitation`}
                  onConfirm={() => revoke.mutate(invitation.id)}
                >
                  <Trans>Revoke</Trans>
                </ConfirmButton>
              </Td>
            </TableRow>
          ))}
        </tbody>
      </Table>
      <LoadMore list={invitations} />
      <FormError error={revoke.error} />
    </section>
  );
}

export function Page() {
  const { t, i18n } = useLingui();
  const me = useMe();
  const withReauth = useReauth();
  const queryClient = useQueryClient();
  const [isInviting, setIsInviting] = useState(false);
  const [removing, setRemoving] = useState<VendorUser | null>(null);
  const [handingOver, setHandingOver] = useState<VendorUser | null>(null);
  const isOwner = useVendorRole() === "owner";
  const isPlanFull = usePlanFull("users");
  const users = useInfiniteQuery(usersQuery);
  const refresh = () => queryClient.invalidateQueries({ queryKey: USERS_KEY });
  const changeRole = useMutation({
    mutationFn: ({ id, role }: { id: string; role: Role }) =>
      withReauth(() => api("PATCH", `/v1/users/${id}`, { role })),
    onSettled: refresh,
  });
  const remove = useMutation({
    mutationFn: (user: VendorUser) => withReauth(() => api("DELETE", `/v1/users/${user.id}`)),
    onSuccess: async () => {
      setRemoving(null);
      await refresh();
    },
  });
  const transfer = useMutation({
    mutationFn: (user: VendorUser) => withReauth(() => api("POST", `/v1/users/${user.id}/transfer-ownership`)),
    onSuccess: async () => {
      setHandingOver(null);
      await queryClient.invalidateQueries({ queryKey: meQuery.queryKey });
      await refresh();
    },
  });
  const items = itemsOf(users.data);

  return (
    <>
      <title>{t`Users`}</title>
      <PageHeader
        icon={Users}
        title={t`Users`}
        description={t`People who work in this vendor and what their role lets them do.`}
        actions={
          <LiveWrites>
            {isPlanFull ? (
              <LinkButton to="/billing">
                <Trans>Upgrade your plan to invite people</Trans>
              </LinkButton>
            ) : (
              <Button onClick={() => setIsInviting(true)}>
                <Trans>Invite a person</Trans>
              </Button>
            )}
          </LiveWrites>
        }
      />
      <LiveWrites>
        <Table label={t`Users`}>
          <TableHead>
            <tr>
              <Th>
                <Trans>Person</Trans>
              </Th>
              <Th>
                <Trans>Role</Trans>
              </Th>
              <Th>
                <Trans>Second factor</Trans>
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
              isLoading={users.isPending}
              error={users.error}
              isEmpty={items.length === 0}
              emptyIcon={Users}
              emptyTitle={t`No users yet`}
            />
            {items.map((user) => {
              const isMe = user.userId === me.user.id;
              const isLockedOwner = user.role === "owner" && !isOwner;
              return (
                <TableRow key={user.id}>
                  <Td>
                    <span className="flex flex-col">
                      <span className="break-words font-medium">
                        {user.name}
                        {isMe && (
                          <span className="text-muted-foreground">
                            {" "}
                            <Trans>(you)</Trans>
                          </span>
                        )}
                      </span>
                      <span className="break-all text-muted-foreground text-xs">{user.email}</span>
                    </span>
                  </Td>
                  <Td className="w-48">
                    {isMe || isLockedOwner ? (
                      i18n._(roleLabel(user.role))
                    ) : (
                      <RoleCell
                        value={user.role}
                        label={t`Role of ${user.name}`}
                        isPending={changeRole.isPending && changeRole.variables?.id === user.id}
                        onSave={(role) => changeRole.mutate({ id: user.id, role })}
                      />
                    )}
                  </Td>
                  <Td>
                    <SecondFactor user={user} />
                  </Td>
                  <Td align="end">
                    {!isMe && !isLockedOwner && (
                      <span className="inline-flex gap-1">
                        {isOwner && (
                          <Button variant="ghost" size="sm" onClick={() => setHandingOver(user)}>
                            <Trans>Transfer ownership</Trans>
                          </Button>
                        )}
                        <Button variant="ghost" size="sm" onClick={() => setRemoving(user)}>
                          <Trans>Remove</Trans>
                        </Button>
                      </span>
                    )}
                  </Td>
                </TableRow>
              );
            })}
          </tbody>
        </Table>
      </LiveWrites>
      <LoadMore list={users} />
      <FormError error={changeRole.error} />
      <InvitationsTable />
      <InviteDialog open={isInviting} onClose={() => setIsInviting(false)} />
      <ConfirmDialog
        open={handingOver !== null}
        onClose={() => setHandingOver(null)}
        title={t`Transfer the ownership to ${handingOver?.name ?? ""}?`}
        description={t`They become an owner of this vendor and you become an admin. You will confirm it is you first.`}
        confirmLabel={t`Transfer ownership`}
        onConfirm={() => handingOver && transfer.mutate(handingOver)}
        isPending={transfer.isPending}
        error={transfer.error}
      />
      <ConfirmDialog
        open={removing !== null}
        onClose={() => setRemoving(null)}
        title={t`Remove ${removing?.name ?? ""}?`}
        description={t`Their sessions end now, their pending invitations and their API keys are revoked.`}
        confirmLabel={t`Remove user`}
        onConfirm={() => removing && remove.mutate(removing)}
        isPending={remove.isPending}
        error={remove.error}
      />
    </>
  );
}
