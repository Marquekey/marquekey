import { Trans, useLingui } from "@lingui/react/macro";
import { fieldMessageOf } from "@marquekey/ui/api-error.ts";
import { Button } from "@marquekey/ui/button.tsx";
import { ConfirmButton, ConfirmDialog } from "@marquekey/ui/confirm-dialog.tsx";
import { Dialog } from "@marquekey/ui/dialog.tsx";
import { Field, FormError, Input, Radio } from "@marquekey/ui/form.tsx";
import { Select } from "@marquekey/ui/select.tsx";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
import { api } from "../../infra/api.ts";
import { useCan } from "../../infra/can.ts";
import { useAllItems } from "../../infra/paged.ts";
import { productsQuery } from "../../infra/product.queries.ts";
import { productToShow, useProductScope, useVendorId } from "../../infra/product-scope.ts";
import { type Plan, plansQuery } from "../../plans/plans.queries.ts";
import {
  RESELLERS_KEY,
  type Reseller,
  type ResellerMember,
  type ResellerMemberRole,
  resellerInvitationsQuery,
  resellerMembersQuery,
} from "./resellers.queries.ts";

const DAY_SECONDS = 86_400;

function slugOf(name: string) {
  return name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
}

function featuresOf(text: string): string[] {
  const codes = text
    .split(",")
    .map((code) => code.trim())
    .filter((code) => code.length > 0);
  return codes.length === 0 ? ["*"] : [...new Set(codes)];
}

function useResellerPlans(productId: string): Plan[] {
  const plans = useAllItems({ ...plansQuery(productId, false), enabled: productId !== "" });
  return plans.items.filter((plan) => plan.kind === "reseller");
}

export function ChangePlanDialog({ reseller, onClose }: { reseller: Reseller | null; onClose: () => void }) {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const ids = { plan: useId(), amount: useId() };
  const plans = useResellerPlans(reseller?.productId ?? "");
  const [planId, setPlanId] = useState("");
  const [unitAmount, setUnitAmount] = useState("");
  const close = () => {
    setPlanId("");
    setUnitAmount("");
    onClose();
  };
  const change = useMutation({
    mutationFn: () =>
      api<Reseller>("POST", `/v1/resellers/${reseller?.id}/plan`, {
        planId,
        ...(unitAmount ? { unitAmount: Number(unitAmount) } : {}),
      }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: RESELLERS_KEY });
      close();
    },
  });
  return (
    <Dialog
      open={reseller !== null}
      onClose={close}
      title={t`Change the plan of ${reseller?.name ?? ""}`}
      description={t`The reseller gets a new certificate with the ceiling of the plan. If the ceiling goes down, licenses are limited at their next document; none is revoked.`}
    >
      <form
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          change.mutate();
        }}
      >
        <Field label={t`New plan`} htmlFor={ids.plan} error={fieldMessageOf(change.error, "planId")}>
          <Select id={ids.plan} required value={planId} onChange={(event) => setPlanId(event.target.value)}>
            <option value="">{t`Choose a plan`}</option>
            {plans
              .filter((plan) => plan.id !== reseller?.planId)
              .map((plan) => (
                <option key={plan.id} value={plan.id}>
                  {plan.name}
                </option>
              ))}
          </Select>
        </Field>
        <Field
          label={t`New price per billing period, in cents`}
          htmlFor={ids.amount}
          error={fieldMessageOf(change.error, "unitAmount")}
          hint={t`Needed when the reseller pays a subscription. It applies from the next invoice.`}
        >
          <Input
            id={ids.amount}
            type="number"
            inputMode="numeric"
            min={0}
            value={unitAmount}
            onChange={(event) => setUnitAmount(event.target.value)}
          />
        </Field>
        <FormError error={change.error} />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" onClick={close}>
            <Trans>Cancel</Trans>
          </Button>
          <Button type="submit" isLoading={change.isPending}>
            <Trans>Change plan</Trans>
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

export function NewResellerDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { t } = useLingui();
  const vendorId = useVendorId();
  const products = useQuery({ ...productsQuery(vendorId), enabled: open });
  const queryClient = useQueryClient();
  const ids = {
    product: useId(),
    name: useId(),
    slug: useId(),
    email: useId(),
    features: useId(),
    mac: useId(),
    mdl: useId(),
    plan: useId(),
  };
  const [productId, setProductId] = useState("");
  const [planId, setPlanId] = useState("");
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [isSlugEdited, setIsSlugEdited] = useState(false);
  const [topology, setTopology] = useState<"tenant" | "server">("tenant");
  const [email, setEmail] = useState("");
  const [features, setFeatures] = useState("");
  const [mac, setMac] = useState("");
  const [mdlDays, setMdlDays] = useState("");
  const scoped = useProductScope();
  const chosenProduct = productToShow(productId, scoped, products.data);
  const plans = useResellerPlans(chosenProduct);
  const create = useMutation({
    mutationFn: () =>
      api<Reseller>("POST", "/v1/resellers", {
        productId: chosenProduct,
        name: name.trim(),
        slug,
        contactEmail: email.trim(),
        ...(planId
          ? { planId }
          : {
              topology,
              ceiling: {
                features: featuresOf(features),
                limits: {},
                ...(mac ? { mac: Number(mac) } : {}),
                ...(mdlDays ? { mdl: Number(mdlDays) * DAY_SECONDS } : {}),
              },
            }),
      }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: RESELLERS_KEY }),
  });
  const close = () => {
    create.reset();
    setName("");
    setSlug("");
    setIsSlugEdited(false);
    setEmail("");
    setPlanId("");
    setFeatures("");
    setMac("");
    setMdlDays("");
    onClose();
  };
  return (
    <Dialog
      open={open}
      onClose={close}
      title={t`New reseller`}
      description={t`A reseller sells one product in this mode with its own issuer, signed by the root of the product.`}
    >
      <form
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          create.mutate(undefined, { onSuccess: close });
        }}
      >
        <Field label={t`Product`} htmlFor={ids.product} error={fieldMessageOf(create.error, "productId")}>
          <Select
            id={ids.product}
            value={chosenProduct}
            onChange={(event) => {
              setProductId(event.target.value);
              setPlanId("");
            }}
          >
            {products.data?.map((product) => (
              <option key={product.id} value={product.id}>
                {product.name}
              </option>
            ))}
          </Select>
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={t`Name`} htmlFor={ids.name} error={fieldMessageOf(create.error, "name")}>
            <Input
              id={ids.name}
              required
              maxLength={120}
              autoComplete="organization"
              value={name}
              onChange={(event) => {
                setName(event.target.value);
                if (!isSlugEdited) {
                  setSlug(slugOf(event.target.value));
                }
              }}
            />
          </Field>
          <Field
            label={t`Slug`}
            htmlFor={ids.slug}
            hint={t`Lowercase letters, digits and dashes.`}
            error={fieldMessageOf(create.error, "slug")}
          >
            <Input
              id={ids.slug}
              required
              minLength={2}
              maxLength={40}
              pattern="[a-z0-9]+(-[a-z0-9]+)*"
              spellCheck={false}
              autoComplete="off"
              value={slug}
              onChange={(event) => {
                setIsSlugEdited(true);
                setSlug(event.target.value);
              }}
            />
          </Field>
        </div>
        <Field label={t`Contact email`} htmlFor={ids.email} error={fieldMessageOf(create.error, "contactEmail")}>
          <Input
            id={ids.email}
            type="email"
            required
            autoComplete="email"
            spellCheck={false}
            value={email}
            onChange={(event) => setEmail(event.target.value)}
          />
        </Field>
        {plans.length > 0 && (
          <Field
            label={t`Reseller plan`}
            htmlFor={ids.plan}
            error={fieldMessageOf(create.error, "planId")}
            hint={planId ? t`The contact gets the invitation or the token of its server by email.` : undefined}
          >
            <Select id={ids.plan} value={planId} onChange={(event) => setPlanId(event.target.value)}>
              <option value="">{t`No plan, set the ceiling by hand`}</option>
              {plans.map((plan) => (
                <option key={plan.id} value={plan.id}>
                  {plan.name}
                </option>
              ))}
            </Select>
          </Field>
        )}
        {!planId && (
          <>
            <fieldset className="flex flex-col gap-1">
              <legend className="mb-1 font-medium text-sm">
                <Trans>Where it runs</Trans>
              </legend>
              <Radio
                name="topology"
                label={t`On this server, with its own users, store and host`}
                checked={topology === "tenant"}
                onChange={() => setTopology("tenant")}
              />
              <Radio
                name="topology"
                label={t`On its own Marquekey server`}
                checked={topology === "server"}
                onChange={() => setTopology("server")}
              />
            </fieldset>
            <Field
              label={t`Features it can sell`}
              htmlFor={ids.features}
              error={fieldMessageOf(create.error, "ceiling.features")}
              hint={t`Feature codes separated by commas. Leave empty for every feature of the product.`}
            >
              <Input
                id={ids.features}
                spellCheck={false}
                autoComplete="off"
                placeholder="reports,sso"
                value={features}
                onChange={(event) => setFeatures(event.target.value)}
              />
            </Field>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field
                label={t`Most activations per license`}
                htmlFor={ids.mac}
                error={fieldMessageOf(create.error, "ceiling.mac")}
                hint={t`Empty means no ceiling.`}
              >
                <Input
                  id={ids.mac}
                  type="number"
                  inputMode="numeric"
                  min={1}
                  value={mac}
                  onChange={(event) => setMac(event.target.value)}
                />
              </Field>
              <Field
                label={t`Longest document, in days`}
                htmlFor={ids.mdl}
                error={fieldMessageOf(create.error, "ceiling.mdl")}
                hint={t`Empty uses the setting of the vendor.`}
              >
                <Input
                  id={ids.mdl}
                  type="number"
                  inputMode="numeric"
                  min={1}
                  value={mdlDays}
                  onChange={(event) => setMdlDays(event.target.value)}
                />
              </Field>
            </div>
          </>
        )}
        <FormError error={create.error} />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" onClick={close}>
            <Trans>Cancel</Trans>
          </Button>
          <Button type="submit" isLoading={create.isPending}>
            <Trans>Create reseller</Trans>
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

export function MembersDialog({
  reseller,
  isLocked,
  onClose,
}: {
  reseller: Reseller | null;
  isLocked: boolean;
  onClose: () => void;
}) {
  const { t } = useLingui();
  const canManage = useCan("resellers:manage", "write", "live");
  const queryClient = useQueryClient();
  const emailId = useId();
  const roleId = useId();
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<ResellerMemberRole>("reseller_admin");
  const members = useAllItems({ ...resellerMembersQuery(reseller?.id ?? ""), enabled: reseller !== null });
  const invitations = useAllItems({ ...resellerInvitationsQuery(reseller?.id ?? ""), enabled: reseller !== null });
  const [removing, setRemoving] = useState<ResellerMember | null>(null);
  const refresh = () => queryClient.invalidateQueries({ queryKey: RESELLERS_KEY });
  const invite = useMutation({
    mutationFn: () => api("POST", `/v1/resellers/${reseller?.id}/invitations`, { email: email.trim(), role }),
    onSuccess: async () => {
      setEmail("");
      await refresh();
    },
  });
  const revoke = useMutation({
    mutationFn: (id: string) => api("DELETE", `/v1/resellers/${reseller?.id}/invitations/${id}`),
    onSuccess: refresh,
  });
  const add = useMutation({
    mutationFn: () => api("POST", `/v1/resellers/${reseller?.id}/members`, { email: email.trim(), role }),
    onSuccess: async () => {
      setEmail("");
      await refresh();
    },
  });
  const remove = useMutation({
    mutationFn: (userId: string) => api("DELETE", `/v1/resellers/${reseller?.id}/members/${userId}`),
    onSuccess: async () => {
      setRemoving(null);
      await refresh();
    },
  });
  const roleLabels: Record<ResellerMemberRole, string> = {
    reseller_admin: t`Admin`,
    reseller_sales: t`Sales`,
    reseller_support: t`Support`,
    reseller_viewer: t`Viewer`,
  };
  return (
    <Dialog
      open={reseller !== null}
      onClose={onClose}
      title={t`People of ${reseller?.name ?? ""}`}
      description={t`They sign in to this server and only see the plans, customers and licenses of this reseller.`}
    >
      <div className="flex flex-col gap-4">
        <ul className="flex flex-col divide-y divide-border rounded-lg border">
          {members.complete && invitations.complete && members.items.length + invitations.items.length === 0 && (
            <li className="px-3 py-3 text-muted-foreground text-sm">
              {isLocked ? <Trans>Nobody yet.</Trans> : <Trans>Nobody yet. Add the first admin of the reseller.</Trans>}
            </li>
          )}
          {members.items.map((member) => (
            <li key={member.userId} className="flex items-center justify-between gap-3 px-3 py-2.5">
              <div className="min-w-0">
                <p className="truncate text-sm">{member.name}</p>
                <p className="truncate text-muted-foreground text-xs">{member.email}</p>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <span className="text-muted-foreground text-xs">{roleLabels[member.role]}</span>
                {canManage && (
                  <Button
                    size="sm"
                    variant="outline"
                    isLoading={remove.isPending && remove.variables === member.userId}
                    onClick={() => setRemoving(member)}
                  >
                    <Trans>Remove</Trans>
                  </Button>
                )}
              </div>
            </li>
          ))}
          {invitations.items.map((invitation) => (
            <li key={invitation.id} className="flex items-center justify-between gap-3 px-3 py-2.5">
              <div className="min-w-0">
                <p className="truncate text-sm">{invitation.email}</p>
                <p className="truncate text-muted-foreground text-xs">
                  <Trans>Invited as {roleLabels[invitation.role]}</Trans>
                </p>
              </div>
              {canManage && (
                <ConfirmButton
                  size="sm"
                  variant="outline"
                  className="shrink-0"
                  isLoading={revoke.isPending && revoke.variables === invitation.id}
                  title={t`Revoke the invitation of ${invitation.email}?`}
                  description={t`The link in their email stops working.`}
                  confirmLabel={t`Revoke invitation`}
                  onConfirm={() => revoke.mutate(invitation.id)}
                >
                  <Trans>Revoke</Trans>
                </ConfirmButton>
              )}
            </li>
          ))}
        </ul>
        <FormError error={members.error ?? invitations.error ?? revoke.error} />
        {canManage && !isLocked && (
          <form
            className="flex flex-col gap-3"
            onSubmit={(event) => {
              event.preventDefault();
              invite.mutate();
            }}
          >
            <div className="grid gap-3 sm:grid-cols-[1fr_10rem]">
              <Field label={t`Email`} htmlFor={emailId} error={fieldMessageOf(add.error ?? invite.error, "email")}>
                <Input
                  id={emailId}
                  type="email"
                  required
                  spellCheck={false}
                  autoComplete="off"
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                />
              </Field>
              <Field label={t`Role`} htmlFor={roleId} error={fieldMessageOf(add.error ?? invite.error, "role")}>
                <Select
                  id={roleId}
                  value={role}
                  onChange={(event) => setRole(event.target.value as ResellerMemberRole)}
                >
                  {(Object.keys(roleLabels) as ResellerMemberRole[]).map((value) => (
                    <option key={value} value={value}>
                      {roleLabels[value]}
                    </option>
                  ))}
                </Select>
              </Field>
            </div>
            <FormError error={add.error ?? invite.error} />
            <div className="flex flex-wrap justify-end gap-2">
              <Button
                type="button"
                variant="outline"
                isLoading={add.isPending}
                disabled={email.trim() === ""}
                onClick={() => add.mutate()}
              >
                <Trans>Add existing account</Trans>
              </Button>
              <Button type="submit" isLoading={invite.isPending}>
                <Trans>Send invitation</Trans>
              </Button>
            </div>
          </form>
        )}
        <ConfirmDialog
          open={removing !== null}
          onClose={() => {
            setRemoving(null);
            remove.reset();
          }}
          title={t`Remove ${removing?.name || removing?.email || ""}?`}
          description={t`They lose access to this reseller right away. Licenses they issued keep working.`}
          confirmLabel={t`Remove`}
          onConfirm={() => removing && remove.mutate(removing.userId)}
          isPending={remove.isPending}
          error={remove.error}
        />
      </div>
    </Dialog>
  );
}
