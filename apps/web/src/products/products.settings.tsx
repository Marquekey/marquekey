import { Trans, useLingui } from "@lingui/react/macro";
import { ApiError, fieldMessageOf } from "@marquekey/ui/api-error.ts";
import { Badge } from "@marquekey/ui/badge.tsx";
import { Button } from "@marquekey/ui/button.tsx";
import { ConfirmDialog } from "@marquekey/ui/confirm-dialog.tsx";
import { Checkbox, Field, FormError, Input, Notice } from "@marquekey/ui/form.tsx";
import { formatDate } from "@marquekey/ui/format.ts";
import { ListCard } from "@marquekey/ui/list-card.tsx";
import { Select } from "@marquekey/ui/select.tsx";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
import { api } from "../infra/api.ts";
import { useCan } from "../infra/can.ts";
import { LinkButton } from "../infra/link-button.tsx";
import { useMode } from "../infra/mode.ts";
import { useReauth } from "../infra/reauth.tsx";
import { useSaleModeLabels } from "./products.labels.ts";
import {
  GO_LIVE_ACTIONS,
  type GoLiveItem,
  goLiveChecklistQuery,
  PRODUCTS_KEY,
  type Product,
  type SaleMode,
} from "./products.queries.ts";

function goLiveItemsOf(error: unknown): GoLiveItem[] {
  if (error instanceof ApiError && Array.isArray(error.problem.items)) {
    return error.problem.items as GoLiveItem[];
  }
  return [];
}

function GoLiveBadge({ item }: { item: GoLiveItem }) {
  if (item.done) {
    return (
      <Badge tone="success" hasGlyph>
        <Trans>Done</Trans>
      </Badge>
    );
  }
  return item.required ? (
    <Badge tone="destructive" hasGlyph>
      <Trans>Required</Trans>
    </Badge>
  ) : (
    <Badge tone="warning" hasGlyph>
      <Trans>Recommended</Trans>
    </Badge>
  );
}

export function GoLiveCard({ product }: { product: Product }) {
  const { t } = useLingui();
  const withReauth = useReauth();
  const queryClient = useQueryClient();
  const canGoLive = useCan("roots:manage", "write", "live");
  const [isConfirming, setIsConfirming] = useState(false);
  const live = product.modes.find((mode) => mode.mode === "live");
  const goLive = useMutation({
    mutationFn: () => withReauth(() => api<Product>("POST", `/v1/products/${product.id}/modes/live/activate`)),
    onSuccess: async () => {
      setIsConfirming(false);
      await queryClient.invalidateQueries({ queryKey: PRODUCTS_KEY });
    },
  });
  const checklist = useQuery({ ...goLiveChecklistQuery(product.id), enabled: !live?.wentLiveAt });
  const refused = goLiveItemsOf(goLive.error);
  const items = refused.length > 0 ? refused : (checklist.data?.items ?? []);
  return (
    <ListCard
      title={t`Go live`}
      description={t`Test mode is for building and trying. Live mode issues licenses your customers use.`}
      action={
        live?.wentLiveAt ? (
          <Badge tone="success" hasGlyph>
            <Trans>Live since {formatDate(live.wentLiveAt)}</Trans>
          </Badge>
        ) : (
          canGoLive && (
            <Button size="sm" onClick={() => setIsConfirming(true)}>
              <Trans>Go live</Trans>
            </Button>
          )
        )
      }
    >
      {live?.wentLiveAt ? (
        <p className="text-muted-foreground text-sm">
          <Trans>Live mode is on. Switch the mode at the top to manage live plans and licenses.</Trans>
        </p>
      ) : (
        <>
          <p className="text-muted-foreground text-sm">
            <Trans>Going live checks that the product is ready. Anything missing is listed here.</Trans>
          </p>
          {items.length > 0 && (
            <ul className="flex flex-col gap-1.5" aria-label={t`Go live checklist`}>
              {items.map((item) => (
                <li key={item.id} className="flex items-center gap-2 text-sm">
                  <GoLiveBadge item={item} />
                  <span className="min-w-0 flex-1">{item.label}</span>
                  {!item.done && GO_LIVE_ACTIONS[item.id] !== undefined && (
                    <LinkButton to={GO_LIVE_ACTIONS[item.id] ?? "/"} variant="outline" size="sm">
                      <Trans>Fix</Trans>
                    </LinkButton>
                  )}
                </li>
              ))}
            </ul>
          )}
        </>
      )}
      <ConfirmDialog
        open={isConfirming}
        onClose={() => {
          setIsConfirming(false);
          goLive.reset();
        }}
        title={t`Go live with ${product.name}?`}
        description={t`Live mode gets its own keys, plans and licenses. This cannot be undone.`}
        confirmLabel={t`Go live`}
        onConfirm={() => goLive.mutate()}
        isPending={goLive.isPending}
        error={goLive.error}
      />
    </ListCard>
  );
}

export function ProductSettings({ product }: { product: Product }) {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const saleLabels = useSaleModeLabels();
  const [mode] = useMode();
  const canEdit = useCan("products:manage", "write", "live", product.id);
  const canChangeSaleMode = useCan("store:manage", "write", "live", product.id);
  const nameId = useId();
  const saleId = useId();
  const srcId = useId();
  const [name, setName] = useState(product.name);
  const [saleMode, setSaleMode] = useState<SaleMode>(product.saleMode);
  const [isChangingSaleMode, setIsChangingSaleMode] = useState(false);
  const [isStripeConfirmed, setIsStripeConfirmed] = useState(false);
  const [srcUrl, setSrcUrl] = useState(product.srcUrl ?? "");
  const [hostnameReporting, setHostnameReporting] = useState(product.hostnameReporting);
  const [labelsReporting, setLabelsReporting] = useState(product.labelsReporting);
  const [customerNameInDocument, setCustomerNameInDocument] = useState(product.customerNameInDocument);
  const [isArchiving, setIsArchiving] = useState(false);
  const refresh = () => queryClient.invalidateQueries({ queryKey: PRODUCTS_KEY });
  const save = useMutation({
    mutationFn: () =>
      api<Product>("PATCH", `/v1/products/${product.id}`, {
        name,
        srcUrl: srcUrl.trim() || null,
        hostnameReporting,
        labelsReporting,
        customerNameInDocument,
      }),
    onSuccess: async (saved) => {
      setName(saved.name);
      setSrcUrl(saved.srcUrl ?? "");
      setHostnameReporting(saved.hostnameReporting);
      setLabelsReporting(saved.labelsReporting);
      setCustomerNameInDocument(saved.customerNameInDocument);
      await refresh();
    },
  });
  const changeSaleMode = useMutation({
    mutationFn: () =>
      api("POST", `/v1/products/${product.id}/sale-mode`, {
        saleMode,
        ...(isStripeConfirmed ? { confirmStripeEmails: true } : {}),
      }),
    onSuccess: async () => {
      setIsChangingSaleMode(false);
      setIsStripeConfirmed(false);
      await refresh();
    },
  });
  const archive = useMutation({
    mutationFn: () => api("POST", `/v1/products/${product.id}/${product.archivedAt ? "unarchive" : "archive"}`),
    onSuccess: async () => {
      setIsArchiving(false);
      await refresh();
    },
  });
  return (
    <ListCard
      title={t`Details`}
      description={t`The slug ${product.slug} is fixed because it is part of every license document.`}
    >
      <form
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          save.mutate();
        }}
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={t`Name`} htmlFor={nameId} error={fieldMessageOf(save.error, "name")}>
            <Input
              id={nameId}
              required
              maxLength={100}
              autoComplete="off"
              disabled={!canEdit}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </Field>
          <Field label={t`How you sell`} htmlFor={saleId} error={fieldMessageOf(save.error, "saleMode")}>
            <div className="flex gap-2">
              <Select
                id={saleId}
                value={saleMode}
                disabled={!canChangeSaleMode}
                onChange={(e) => setSaleMode(e.target.value as SaleMode)}
              >
                {(Object.keys(saleLabels) as SaleMode[]).map((key) => (
                  <option key={key} value={key}>
                    {saleLabels[key]}
                  </option>
                ))}
              </Select>
              {canChangeSaleMode && (
                <Button
                  type="button"
                  variant="outline"
                  disabled={saleMode === product.saleMode}
                  onClick={() => setIsChangingSaleMode(true)}
                >
                  <Trans>Change</Trans>
                </Button>
              )}
            </div>
          </Field>
        </div>
        <Field
          label={t`Server address`}
          htmlFor={srcId}
          error={fieldMessageOf(save.error, "srcUrl")}
          hint={t`Where apps activate and refresh. Leave empty to use this server. The host must be verified first.`}
        >
          <Input
            id={srcId}
            type="url"
            maxLength={300}
            autoComplete="off"
            placeholder="https://licenses.example.com"
            disabled={!canEdit}
            value={srcUrl}
            onChange={(e) => setSrcUrl(e.target.value)}
          />
        </Field>
        <fieldset className="flex flex-col gap-1">
          <legend className="mb-1 font-medium text-sm">
            <Trans>What apps may report</Trans>
          </legend>
          <Checkbox
            label={t`Host name of each instance`}
            disabled={!canEdit}
            checked={hostnameReporting}
            onChange={(e) => setHostnameReporting(e.target.checked)}
          />
          <Checkbox
            label={t`Labels of each instance`}
            disabled={!canEdit}
            checked={labelsReporting}
            onChange={(e) => setLabelsReporting(e.target.checked)}
          />
          <Checkbox
            label={t`Put the customer name in license documents`}
            disabled={!canEdit}
            checked={customerNameInDocument}
            onChange={(e) => setCustomerNameInDocument(e.target.checked)}
          />
        </fieldset>
        <FormError error={save.error} />
        {save.isSuccess && (
          <Notice>
            <Trans>Saved.</Trans>
          </Notice>
        )}
        {canEdit && (
          <div className="flex flex-wrap justify-between gap-2">
            <Button type="button" variant="outline" onClick={() => setIsArchiving(true)}>
              {product.archivedAt ? <Trans>Restore product</Trans> : <Trans>Archive product</Trans>}
            </Button>
            <Button type="submit" isLoading={save.isPending}>
              <Trans>Save changes</Trans>
            </Button>
          </div>
        )}
      </form>
      <ConfirmDialog
        open={isChangingSaleMode}
        onClose={() => {
          setIsChangingSaleMode(false);
          setIsStripeConfirmed(false);
          changeSaleMode.reset();
        }}
        title={t`Change how you sell ${product.name}?`}
        description={
          <>
            <span className="block">
              <Trans>
                The preset changes the switches of the store right away. Existing licenses, subscriptions and trials are
                never touched.
              </Trans>
            </span>
            {mode === "live" && (
              <Checkbox
                label={t`Stripe emails and retries are set up in my Stripe account`}
                checked={isStripeConfirmed}
                onChange={(event) => setIsStripeConfirmed(event.target.checked)}
              />
            )}
          </>
        }
        confirmLabel={t`Change sale mode`}
        onConfirm={() => changeSaleMode.mutate()}
        isPending={changeSaleMode.isPending}
        error={changeSaleMode.error}
      />
      <ConfirmDialog
        open={isArchiving}
        onClose={() => setIsArchiving(false)}
        title={product.archivedAt ? t`Restore ${product.name}?` : t`Archive ${product.name}?`}
        description={
          product.archivedAt
            ? t`The product shows up again and can issue licenses.`
            : t`An archived product stops issuing licenses. Existing licenses keep working.`
        }
        confirmLabel={product.archivedAt ? t`Restore product` : t`Archive product`}
        onConfirm={() => archive.mutate()}
        isPending={archive.isPending}
        error={archive.error}
      />
    </ListCard>
  );
}
