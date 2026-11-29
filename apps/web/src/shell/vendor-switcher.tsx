import { Trans, useLingui } from "@lingui/react/macro";
import { fieldMessageOf } from "@marquekey/ui/api-error.ts";
import { Badge } from "@marquekey/ui/badge.tsx";
import { Button } from "@marquekey/ui/button.tsx";
import { Dialog } from "@marquekey/ui/dialog.tsx";
import { Field, FormError, Input } from "@marquekey/ui/form.tsx";
import { Menu } from "@marquekey/ui/menu.tsx";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { Building2, Check, ChevronsUpDown, CreditCard, Plus } from "lucide-react";
import { useId, useState } from "react";
import { api } from "../infra/api.ts";
import { currentVendorOf, type Me, type Role, useIsCloud } from "../infra/session.ts";
import { roleLabel } from "../roles/roles.labels.ts";
import { type CloudVendor, cloudVendorsQuery } from "./vendor-switcher.queries.ts";

interface Choice {
  id: string;
  membershipId: string;
  name: string;
  role: Role;
  plan: string | null;
}

function choicesOf(me: Me, cloud: CloudVendor[] | undefined): Choice[] {
  const plans = new Map((cloud ?? []).map((vendor) => [vendor.id, vendor.plan]));
  return me.vendors.map((vendor) => ({ ...vendor, plan: plans.get(vendor.id) ?? null }));
}

interface Selection {
  membershipId: string;
  to?: "/" | "/billing";
}

function useSelectVendor() {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  return useMutation({
    mutationFn: ({ membershipId }: Selection) => api("POST", "/v1/sessions/select-vendor", { membershipId }),
    onSuccess: async (_, { to = "/" }) => {
      await navigate({ to });
      await queryClient.resetQueries();
    },
  });
}

const ITEM =
  "flex min-h-10 w-full items-center gap-3 rounded-md px-3 py-1.5 text-left text-sm outline-none hover:bg-accent focus-visible:bg-accent focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50";

function VendorLine({ choice }: { choice: Choice }) {
  const { i18n } = useLingui();
  return (
    <span className="flex min-w-0 flex-1 flex-col">
      <span className="truncate font-medium">{choice.name}</span>
      <span className="flex items-center gap-1.5 text-muted-foreground text-xs">
        {i18n._(roleLabel(choice.role))}
        {choice.plan && (
          <Badge tone="neutral" translate="no">
            {choice.plan}
          </Badge>
        )}
      </span>
    </span>
  );
}

function CreateVendorDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { t } = useLingui();
  const nameId = useId();
  const [name, setName] = useState("");
  const select = useSelectVendor();
  const create = useMutation({
    mutationFn: () => api<CloudVendor>("POST", "/v1/cloud/vendors", { name }),
    onSuccess: (vendor) => {
      onClose();
      setName("");
      select.mutate({ membershipId: vendor.membershipId });
    },
  });
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={t`Create a vendor`}
      description={t`A new vendor starts on the Dev plan, in test mode, with an example product. You can own one vendor on the Dev plan.`}
    >
      <form
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          create.mutate();
        }}
      >
        <Field
          label={t`Name`}
          htmlFor={nameId}
          error={fieldMessageOf(create.error, "name")}
          hint={t`The name of the company or project that sells the software.`}
        >
          <Input
            id={nameId}
            required
            name="name"
            maxLength={100}
            autoComplete="organization"
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </Field>
        <FormError error={create.error} />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" onClick={onClose}>
            <Trans>Cancel</Trans>
          </Button>
          <Button type="submit" isLoading={create.isPending}>
            <Trans>Create vendor</Trans>
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

export function CreateVendorEntry({
  blocking,
  isBusy,
  onCreate,
  onBilling,
}: {
  blocking: CloudVendor | null;
  isBusy: boolean;
  onCreate: () => void;
  onBilling: (vendor: CloudVendor) => void;
}) {
  const reasonId = useId();
  if (!blocking) {
    return (
      <button type="button" role="menuitem" onClick={onCreate} className={ITEM}>
        <Plus aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
        <Trans>Create a vendor</Trans>
      </button>
    );
  }
  const name = blocking.name;
  return (
    <>
      <button type="button" role="menuitem" disabled aria-describedby={reasonId} className={ITEM}>
        <Plus aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
        <Trans>Create a vendor</Trans>
      </button>
      <p id={reasonId} role="none" className="px-3 pb-1.5 text-pretty text-muted-foreground text-xs">
        {blocking.plan === "dev" ? (
          <Trans>
            Every vendor starts on the Dev plan, and you can own one: {name} uses it. Move {name} to a paid plan from
            its Billing, then create another.
          </Trans>
        ) : (
          <Trans>
            Every vendor starts on the Dev plan, and you can own one: {name} goes back to Dev at the end of its period.
            Keep its plan from its Billing, then create another.
          </Trans>
        )}
      </p>
      <button type="button" role="menuitem" disabled={isBusy} onClick={() => onBilling(blocking)} className={ITEM}>
        <CreditCard aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
        <span className="min-w-0 truncate">
          <Trans>Open Billing of {name}</Trans>
        </span>
      </button>
    </>
  );
}

export function VendorSwitcher({ me }: { me: Me }) {
  const { t } = useLingui();
  const isCloud = useIsCloud();
  const cloud = useQuery({ ...cloudVendorsQuery, enabled: isCloud });
  const select = useSelectVendor();
  const navigate = useNavigate();
  const [isCreating, setIsCreating] = useState(false);
  const current = currentVendorOf(me);
  if (!current || (!isCloud && me.vendors.length < 2)) {
    return null;
  }
  const choices = choicesOf(me, cloud.data?.data);
  const blocking = cloud.data?.data.find((vendor) => vendor.blocksNewVendor) ?? null;
  const openBilling = (vendor: CloudVendor) => {
    if (vendor.id === current.id) {
      void navigate({ to: "/billing" });
      return;
    }
    select.mutate({ membershipId: vendor.membershipId, to: "/billing" });
  };
  return (
    <>
      <Menu
        trigger={({ toggle, triggerProps }) => (
          <Button
            variant="outline"
            size="sm"
            onClick={toggle}
            {...triggerProps}
            aria-label={t`Vendor: ${current.name}. Switch vendor`}
            className="min-w-0 max-w-44 sm:max-w-56"
          >
            <Building2 aria-hidden="true" />
            <span className="truncate">{current.name}</span>
            <ChevronsUpDown aria-hidden="true" className="text-muted-foreground" />
          </Button>
        )}
        className="w-72"
      >
        {(close) => (
          <>
            {choices.map((choice) => {
              const isCurrent = choice.id === current.id;
              return (
                <button
                  key={choice.id}
                  type="button"
                  role="menuitemradio"
                  aria-checked={isCurrent}
                  disabled={select.isPending}
                  onClick={() => {
                    close();
                    if (!isCurrent) {
                      select.mutate({ membershipId: choice.membershipId });
                    }
                  }}
                  className={ITEM}
                >
                  <VendorLine choice={choice} />
                  <Check aria-hidden="true" className={isCurrent ? "size-4 shrink-0" : "invisible size-4 shrink-0"} />
                </button>
              );
            })}
            {isCloud && (
              <>
                <hr className="my-1 border-border" />
                <CreateVendorEntry
                  blocking={blocking}
                  isBusy={select.isPending}
                  onCreate={() => {
                    close();
                    setIsCreating(true);
                  }}
                  onBilling={(vendor) => {
                    close();
                    openBilling(vendor);
                  }}
                />
              </>
            )}
          </>
        )}
      </Menu>
      <FormError error={select.error} />
      <CreateVendorDialog open={isCreating} onClose={() => setIsCreating(false)} />
    </>
  );
}

export function VendorChoice({ me }: { me: Me }) {
  const select = useSelectVendor();
  const choices = choicesOf(me, undefined);
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <h1 className="font-semibold text-xl">
          <Trans>Choose a vendor</Trans>
        </h1>
        <p className="text-muted-foreground text-sm">
          <Trans>
            You are a member of more than one vendor. The dashboard works on one at a time; switch from the top bar.
          </Trans>
        </p>
      </div>
      <ul className="flex flex-col gap-1 rounded-lg border p-1">
        {choices.map((choice) => (
          <li key={choice.id}>
            <button
              type="button"
              disabled={select.isPending}
              onClick={() => select.mutate({ membershipId: choice.membershipId })}
              className={ITEM}
            >
              <Building2 aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
              <VendorLine choice={choice} />
            </button>
          </li>
        ))}
      </ul>
      <FormError error={select.error} />
    </div>
  );
}
