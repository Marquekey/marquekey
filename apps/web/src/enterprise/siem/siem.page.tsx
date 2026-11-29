import { msg, plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import type { Permission } from "@marquekey/platform/roles";
import { fieldMessageOf } from "@marquekey/ui/api-error.ts";
import { Badge } from "@marquekey/ui/badge.tsx";
import { Button } from "@marquekey/ui/button.tsx";
import { ConfirmDialog } from "@marquekey/ui/confirm-dialog.tsx";
import { Dialog } from "@marquekey/ui/dialog.tsx";
import { Checkbox, Field, FormError, Input, Notice } from "@marquekey/ui/form.tsx";
import { PageHeader } from "@marquekey/ui/page-header.tsx";
import { type RowAction, RowActions } from "@marquekey/ui/row-actions.tsx";
import { Select } from "@marquekey/ui/select.tsx";
import { Table, TableHead, TableRow, TableState, Td, Th } from "@marquekey/ui/table.tsx";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { History, Pause, Pencil, Play, RotateCcw, Send, Trash2 } from "lucide-react";
import { useId, useState } from "react";
import { EnterpriseGate } from "../../capabilities/capabilities.gate.tsx";
import { api } from "../../infra/api.ts";
import { LoadMore } from "../../infra/load-more.tsx";
import { itemsOf } from "../../infra/paged.ts";
import type { NavEntry } from "../../infra/pages.ts";
import { productsQuery } from "../../infra/product.queries.ts";
import { useVendorId } from "../../infra/product-scope.ts";
import {
  SIEM_FIELDS,
  SIEM_KEY,
  SIEM_PROVIDER_NAMES,
  SIEM_PROVIDERS,
  type SiemDestination,
  type SiemProvider,
  type SiemTestResult,
  siemDestinationsQuery,
} from "./siem.queries.ts";

export const route = "/organization/siem";

export const permission: Permission = "siem:manage";

export const nav: NavEntry = {
  section: "enterprise",
  label: msg`SIEM export`,
  icon: History,
  capability: "events.siem",
};

export function DestinationDialog({
  destination,
  open,
  onClose,
}: {
  destination: SiemDestination | null;
  open: boolean;
  onClose: () => void;
}) {
  const { t, i18n } = useLingui();
  const queryClient = useQueryClient();
  const ids = { name: useId(), provider: useId(), filter: useId() };
  const fieldIds = useId();
  const productList = useQuery({ ...productsQuery(useVendorId()), enabled: open });
  const [provider, setProvider] = useState<SiemProvider>("http");
  const [name, setName] = useState("");
  const [values, setValues] = useState<Record<string, string>>({});
  const [filter, setFilter] = useState("");
  const [productIds, setProductIds] = useState<string[]>([]);
  const [seed, setSeed] = useState<string | null>(null);
  const key = destination?.id ?? "new";
  if (open && seed !== key) {
    setSeed(key);
    setProvider(destination?.provider ?? "http");
    setName(destination?.name ?? "");
    setValues(destination ? { ...destination.config } : {});
    setFilter(destination?.eventFilter.join(", ") ?? "");
    setProductIds(destination?.productIds ?? []);
  }
  const shown = destination?.provider ?? provider;
  const fields = SIEM_FIELDS[shown];
  const clean = (isSecret: boolean) =>
    Object.fromEntries(
      fields
        .filter((field) => field.isSecret === isSecret && (values[field.name] ?? "").trim() !== "")
        .map((field) => [field.name, (values[field.name] ?? "").trim()]),
    );
  const eventFilter = filter
    .split(",")
    .map((item) => item.trim())
    .filter((item) => item !== "");
  const save = useMutation({
    mutationFn: () => {
      const secrets = clean(true);
      const base = {
        name: name.trim(),
        config: clean(false),
        eventFilter,
        productIds: productIds.length > 0 ? productIds : null,
      };
      return destination
        ? api("PATCH", `/v1/siem/destinations/${destination.id}`, {
            ...base,
            ...(Object.keys(secrets).length > 0 ? { secrets } : {}),
          })
        : api("POST", "/v1/siem/destinations", { ...base, provider, secrets });
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: SIEM_KEY });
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
      title={destination ? t`Edit SIEM destination` : t`New SIEM destination`}
      description={t`Marquekey sends your live events to this destination in order, at least once. Each event carries its id so you can remove duplicates.`}
    >
      <form
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          save.mutate();
        }}
      >
        <Field label={t`Name`} htmlFor={ids.name} error={fieldMessageOf(save.error ?? productList.error, "name")}>
          <Input
            id={ids.name}
            required
            maxLength={80}
            autoComplete="off"
            placeholder={t`Splunk production`}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </Field>
        {!destination && (
          <Field
            label={t`Provider`}
            htmlFor={ids.provider}
            error={fieldMessageOf(save.error ?? productList.error, "provider")}
          >
            <Select
              id={ids.provider}
              value={provider}
              onChange={(e) => {
                setProvider(e.target.value as SiemProvider);
                setValues({});
              }}
            >
              {SIEM_PROVIDERS.map((item) => (
                <option key={item} value={item}>
                  {SIEM_PROVIDER_NAMES[item]}
                </option>
              ))}
            </Select>
          </Field>
        )}
        {fields.map((field) => {
          const id = `${fieldIds}-${field.name}`;
          return (
            <Field
              key={field.name}
              label={i18n._(field.label)}
              htmlFor={id}
              error={fieldMessageOf(save.error, field.isSecret ? `secrets.${field.name}` : `config.${field.name}`)}
              hint={
                field.isSecret && destination
                  ? t`Leave the secrets empty to keep them. To change one, or where the events go, enter all of them again.`
                  : undefined
              }
            >
              {field.options ? (
                <Select
                  id={id}
                  value={values[field.name] ?? field.options[0] ?? ""}
                  onChange={(e) => setValues((current) => ({ ...current, [field.name]: e.target.value }))}
                >
                  {field.options.map((option) => (
                    <option key={option} value={option}>
                      {option}
                    </option>
                  ))}
                </Select>
              ) : (
                <Input
                  id={id}
                  type={field.isSecret ? "password" : "text"}
                  required={field.isRequired && (!field.isSecret || !destination)}
                  maxLength={field.isSecret ? 4096 : 2048}
                  autoComplete="off"
                  spellCheck={false}
                  placeholder={field.placeholder}
                  value={values[field.name] ?? ""}
                  onChange={(e) => setValues((current) => ({ ...current, [field.name]: e.target.value }))}
                />
              )}
            </Field>
          );
        })}
        <Field
          label={t`Events to send`}
          htmlFor={ids.filter}
          error={fieldMessageOf(save.error ?? productList.error, "eventFilter")}
          hint={t`Event types separated by commas, such as license.* or activation.created. Empty sends every event.`}
        >
          <Input
            id={ids.filter}
            autoComplete="off"
            spellCheck={false}
            placeholder="license.*, activation.*"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          />
        </Field>
        <fieldset className="flex max-h-40 flex-col gap-1 overflow-y-auto">
          <legend className="mb-1 font-medium text-sm">
            <Trans>Products</Trans>
          </legend>
          <p className="text-muted-foreground text-xs">
            <Trans>Pick none to send the events of every product and of the vendor itself.</Trans>
          </p>
          {(productList.data ?? []).map((product) => (
            <Checkbox
              key={product.id}
              label={product.name}
              checked={productIds.includes(product.id)}
              onChange={(e) =>
                setProductIds((current) =>
                  e.target.checked ? [...current, product.id] : current.filter((item) => item !== product.id),
                )
              }
            />
          ))}
        </fieldset>
        <FormError error={save.error ?? productList.error} />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" onClick={close}>
            <Trans>Cancel</Trans>
          </Button>
          <Button type="submit" isLoading={save.isPending}>
            <Trans>Save destination</Trans>
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function ReplayDialog({ destination, onClose }: { destination: SiemDestination; onClose: () => void }) {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const id = useId();
  const [from, setFrom] = useState("");
  const replay = useMutation({
    mutationFn: () =>
      api(
        "POST",
        `/v1/siem/destinations/${destination.id}/replay?from=${encodeURIComponent(new Date(from).toISOString())}`,
      ),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: SIEM_KEY });
      onClose();
    },
  });
  return (
    <Dialog
      open
      onClose={onClose}
      title={t`Send events again`}
      description={t`Marquekey sends every event since this date again, in order. Events older than the retention of your events are gone.`}
    >
      <form
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          replay.mutate();
        }}
      >
        <Field label={t`From`} htmlFor={id}>
          <Input id={id} type="datetime-local" required value={from} onChange={(e) => setFrom(e.target.value)} />
        </Field>
        <FormError error={replay.error} />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" onClick={onClose}>
            <Trans>Cancel</Trans>
          </Button>
          <Button type="submit" isLoading={replay.isPending} disabled={from === ""}>
            <Trans>Send again</Trans>
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

const STATUS_TONES = { active: "success", failing: "destructive", paused: "neutral" } as const;

function DestinationRow({
  destination,
  isLocked,
  onEdit,
}: {
  destination: SiemDestination;
  isLocked: boolean;
  onEdit: () => void;
}) {
  const { t, i18n } = useLingui();
  const queryClient = useQueryClient();
  const [isDeleting, setIsDeleting] = useState(false);
  const [isReplaying, setIsReplaying] = useState(false);
  const refresh = () => queryClient.invalidateQueries({ queryKey: SIEM_KEY });
  const isPaused = destination.status === "paused";
  const toggle = useMutation({
    mutationFn: () => api("POST", `/v1/siem/destinations/${destination.id}/${isPaused ? "resume" : "pause"}`),
    onSuccess: refresh,
  });
  const test = useMutation({
    mutationFn: () => api<SiemTestResult>("POST", `/v1/siem/destinations/${destination.id}/test`),
    onSuccess: refresh,
  });
  const remove = useMutation({
    mutationFn: () => api("DELETE", `/v1/siem/destinations/${destination.id}`),
    onSuccess: async () => {
      setIsDeleting(false);
      await refresh();
    },
  });
  const statusLabel = (status: SiemDestination["status"]) =>
    ({ active: t`Active`, failing: t`Failing`, paused: t`Paused` })[status];
  const actions: RowAction[] = [
    { label: t`Send a test event`, icon: Send, onSelect: () => test.mutate() },
    { label: t`Edit`, icon: Pencil, onSelect: onEdit },
    { label: isPaused ? t`Resume` : t`Pause`, icon: isPaused ? Play : Pause, onSelect: () => toggle.mutate() },
    { label: t`Send events again`, icon: RotateCcw, onSelect: () => setIsReplaying(true) },
    { label: t`Delete`, icon: Trash2, isDestructive: true, onSelect: () => setIsDeleting(true) },
  ];
  const host =
    destination.config.url ??
    destination.config.endpoint ??
    destination.config.ingestingHost ??
    destination.config.site ??
    "";
  return (
    <TableRow>
      <Td className="max-w-64">
        {isLocked ? (
          <span>{destination.name}</span>
        ) : (
          <button type="button" onClick={onEdit} className="text-left underline-offset-4 hover:underline">
            {destination.name}
          </button>
        )}
        <span className="block break-all text-muted-foreground text-xs">{host}</span>
        <FormError error={toggle.error ?? test.error} />
        {test.data && (
          <Notice tone={test.data.ok ? "success" : "warning"}>
            {test.data.ok
              ? t`The test event arrived in ${test.data.durationMs} ms.`
              : t`The test event did not arrive (${test.data.error ?? ""}).`}
          </Notice>
        )}
      </Td>
      <Td>{SIEM_PROVIDER_NAMES[destination.provider]}</Td>
      <Td className="text-muted-foreground text-xs">
        {destination.eventFilter.length === 0
          ? t`Every event`
          : plural(destination.eventFilter.length, { one: "# event type", other: "# event types" })}
      </Td>
      <Td className="text-muted-foreground text-xs">
        {destination.lastDeliveredAt
          ? i18n.date(destination.lastDeliveredAt, { dateStyle: "medium", timeStyle: "short" })
          : "-"}
      </Td>
      <Td>
        <Badge tone={STATUS_TONES[destination.status]} hasGlyph>
          {statusLabel(destination.status)}
        </Badge>
        {destination.status === "failing" && (
          <span className="mt-1 block max-w-56 text-muted-foreground text-xs">
            <Trans>Retrying. Delivery resumes from the same event when the destination answers.</Trans>
          </span>
        )}
      </Td>
      <Td align="end">
        {!isLocked && <RowActions label={t`Actions for ${destination.name}`} actions={actions} />}
        {isReplaying && <ReplayDialog destination={destination} onClose={() => setIsReplaying(false)} />}
        <ConfirmDialog
          open={isDeleting}
          onClose={() => setIsDeleting(false)}
          title={t`Delete this destination?`}
          description={t`Events stop and the saved secrets are removed. This cannot be undone.`}
          confirmLabel={t`Delete destination`}
          onConfirm={() => remove.mutate()}
          isPending={remove.isPending}
          error={remove.error}
        />
      </Td>
    </TableRow>
  );
}

function DestinationsList({ isLocked }: { isLocked: boolean }) {
  const { t } = useLingui();
  const list = useInfiniteQuery(siemDestinationsQuery(true));
  const items = itemsOf(list.data);
  const [editing, setEditing] = useState<SiemDestination | null | undefined>(undefined);
  return (
    <>
      <PageHeader
        icon={History}
        title={t`SIEM export`}
        description={t`Send the live events of your account to your SIEM or log platform, in order and at least once.`}
        actions={
          !isLocked && (
            <Button onClick={() => setEditing(null)}>
              <Trans>New destination</Trans>
            </Button>
          )
        }
      />
      <Table label={t`SIEM destinations`}>
        <TableHead>
          <tr>
            <Th>
              <Trans>Name</Trans>
            </Th>
            <Th>
              <Trans>Provider</Trans>
            </Th>
            <Th>
              <Trans>Events</Trans>
            </Th>
            <Th>
              <Trans>Last delivery</Trans>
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
            isLoading={list.isPending}
            error={list.error}
            isEmpty={items.length === 0}
            emptyIcon={History}
            emptyTitle={t`No SIEM destinations`}
            emptyDescription={t`Connect Splunk, Datadog, Elasticsearch, Loki, Better Stack or any HTTP endpoint to keep your audit trail outside Marquekey.`}
          />
          {items.map((destination) => (
            <DestinationRow
              key={destination.id}
              destination={destination}
              isLocked={isLocked}
              onEdit={() => setEditing(destination)}
            />
          ))}
        </tbody>
      </Table>
      <LoadMore list={list} />
      <DestinationDialog
        destination={editing ?? null}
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
      <title>{t`SIEM export`}</title>
      <EnterpriseGate capability="events.siem" feature={t`SIEM export`} keepWhenLocked>
        {(isLocked) => <DestinationsList isLocked={isLocked} />}
      </EnterpriseGate>
    </>
  );
}
