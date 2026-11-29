import { plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { isEnvironmentMode } from "@marquekey/platform/modes";
import { Button } from "@marquekey/ui/button.tsx";
import { ConfirmNameDialog } from "@marquekey/ui/dialog.tsx";
import { Field, FormError, Notice } from "@marquekey/ui/form.tsx";
import { ListCard } from "@marquekey/ui/list-card.tsx";
import { Select } from "@marquekey/ui/select.tsx";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
import { api } from "../infra/api.ts";
import { useMode } from "../infra/mode.ts";
import { useAllItems } from "../infra/paged.ts";
import { pollUntil } from "../infra/poll.ts";
import { useReauth } from "../infra/reauth.tsx";
import { currentVendorOf, useMe } from "../infra/session.ts";
import { productListQuery } from "../products/products.queries.ts";

export interface Purge {
  id: string;
  productId: string | null;
  mode: string;
  status: "pending" | "running" | "done" | "failed";
  deleted: Record<string, number>;
  createdAt: string;
  finishedAt: string | null;
}

const POLL_MS = 1500;

const NOTICE_TONE = { pending: "info", running: "info", done: "success", failed: "warning" } as const;

function progressText(status: Purge["status"], total: number) {
  if (status === "done") {
    return plural(total, { one: "Done. # record deleted.", other: "Done. # records deleted." });
  }
  if (status === "failed") {
    return plural(total, {
      one: "The deletion stopped after # record. Delete test data again to resume it.",
      other: "The deletion stopped after # records. Delete test data again to resume it.",
    });
  }
  return plural(total, {
    one: "Deleting in the background. # record so far.",
    other: "Deleting in the background. # records so far.",
  });
}

export function TestDataPanel() {
  const { t } = useLingui();
  const me = useMe();
  const [mode] = useMode();
  const withReauth = useReauth();
  const queryClient = useQueryClient();
  const scopeId = useId();
  const confirmId = useId();
  const products = useAllItems(productListQuery(false)).items;
  const [productId, setProductId] = useState("");
  const [isConfirming, setIsConfirming] = useState(false);
  const [purgeId, setPurgeId] = useState<string | null>(null);
  const vendor = currentVendorOf(me);
  const product = products.find((item) => item.id === productId);
  const expected = product ? product.slug : (vendor?.slug ?? "");
  const request = useMutation({
    mutationFn: (confirm: string) =>
      withReauth(() =>
        api<Purge>(
          "DELETE",
          `/v1/test-data?${new URLSearchParams({ ...(productId ? { product: productId } : {}), confirm })}`,
        ),
      ),
    onSuccess: (purge) => {
      queryClient.setQueryData(["test-data", purge.id], purge);
      setPurgeId(purge.id);
    },
  });
  const progress = useQuery({
    queryKey: ["test-data", purgeId],
    queryFn: () =>
      api<Purge>("GET", `/v1/test-data/${purgeId}`, undefined, {
        ...(request.data ? { "marquekey-mode": request.data.mode } : {}),
      }),
    enabled: purgeId !== null,
    refetchInterval: pollUntil<Purge>((purge) => purge.status === "done" || purge.status === "failed", POLL_MS),
  });
  const purge = progress.data ?? request.data;
  const total = purge ? Object.values(purge.deleted).reduce((sum, count) => sum + count, 0) : 0;
  return (
    <ListCard
      title={t`Delete test data`}
      description={
        isEnvironmentMode(mode)
          ? t`Removes the customers, licenses, activations, events and webhooks of this environment. Plans, catalog and keys stay. Test and live data are never touched.`
          : t`Removes the customers, licenses, activations, events and webhooks of test mode. Plans, catalog and keys stay. Environments and live data are never touched.`
      }
    >
      <div className="max-w-sm">
        <Field label={t`What to delete`} htmlFor={scopeId}>
          <Select id={scopeId} value={productId} onChange={(e) => setProductId(e.target.value)}>
            <option value="">{t`Test data of all products`}</option>
            {products.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </Select>
        </Field>
      </div>
      {purge ? <Notice tone={NOTICE_TONE[purge.status]}>{progressText(purge.status, total)}</Notice> : null}
      <FormError error={request.error ?? progress.error} />
      <div>
        <Button variant="destructive" isLoading={request.isPending} onClick={() => setIsConfirming(true)}>
          <Trans>Delete test data</Trans>
        </Button>
      </div>
      <ConfirmNameDialog
        open={isConfirming}
        onClose={() => setIsConfirming(false)}
        title={t`Delete test data?`}
        label={t`Type ${expected} to confirm`}
        inputId={confirmId}
        submitLabel={t`Delete test data`}
        expected={expected}
        onConfirm={(typed) => request.mutate(typed)}
      >
        <p className="text-muted-foreground text-sm">
          <Trans>This cannot be undone.</Trans>
        </p>
      </ConfirmNameDialog>
    </ListCard>
  );
}
