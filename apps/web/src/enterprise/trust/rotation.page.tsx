import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import type { Permission } from "@marquekey/platform/roles";
import { fieldMessageOf } from "@marquekey/ui/api-error.ts";
import { Badge } from "@marquekey/ui/badge.tsx";
import { Button } from "@marquekey/ui/button.tsx";
import { Card, CardContent, CardHeader, CardTitle } from "@marquekey/ui/card.tsx";
import { CopyButton, CopyField } from "@marquekey/ui/copy-button.tsx";
import { EmptyState } from "@marquekey/ui/empty-state.tsx";
import { Field, FormError, Input, Notice } from "@marquekey/ui/form.tsx";
import { formatDateOrNever } from "@marquekey/ui/format.ts";
import { PageHeader } from "@marquekey/ui/page-header.tsx";
import { LoadingOrError } from "@marquekey/ui/page-state.tsx";
import { Select } from "@marquekey/ui/select.tsx";
import { Table, TableHead, TableRow, Td, Th } from "@marquekey/ui/table.tsx";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { KeyRound } from "lucide-react";
import { type FormEvent, type ReactNode, useId, useState } from "react";
import { EnterpriseLockCard, useCapabilityGate } from "../../capabilities/capabilities.gate.tsx";
import { api } from "../../infra/api.ts";
import { useCan } from "../../infra/can.ts";
import { useMode } from "../../infra/mode.ts";
import type { NavEntry } from "../../infra/pages.ts";
import { productsQuery } from "../../infra/product.queries.ts";
import { useProductScope, useVendorId } from "../../infra/product-scope.ts";
import { useReauth } from "../../infra/reauth.tsx";
import { PromoteDialog, RetireDialog } from "./rotation.dialogs.tsx";
import { publicKeySnippet, ROTATION_STEPS, type RotationStep, rotationOf } from "./rotation.model.ts";
import {
  adoptionQuery,
  type ProductRoot,
  type ProductRoots,
  ROTATION_KEY,
  type RootAdoption,
  rootsQuery,
} from "./rotation.queries.ts";

export const route = "/developers/root-rotation";

export const permission: Permission = "roots:manage";

export const nav: NavEntry = {
  section: "enterprise",
  label: msg`Root rotation`,
  icon: KeyRound,
  capability: "trust.rotation",
};

type Adoption = RootAdoption["roots"][number];

function useRefreshRotation() {
  const queryClient = useQueryClient();
  return () => queryClient.invalidateQueries({ queryKey: ROTATION_KEY });
}

function AdoptionBar({ adoption, targetPercent }: { adoption: Adoption; targetPercent: number }) {
  const { t } = useLingui();
  const { adopted, total, percent, left, withoutVersion, minVersion } = adoption;
  return (
    <div className="flex flex-col gap-2">
      {/* biome-ignore lint/a11y/useSemanticElements: the native meter element cannot show the target mark. */}
      <div
        role="meter"
        aria-label={t`Activations on version ${minVersion ?? ""} or newer`}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
        aria-valuetext={`${percent}%`}
        className="relative h-2.5 w-full rounded-full bg-muted"
      >
        <div
          className={adoption.isReached ? "h-full rounded-full bg-success" : "h-full rounded-full bg-primary"}
          style={{ width: `${percent}%` }}
        />
        <div
          aria-hidden="true"
          className="-top-1 absolute h-4.5 w-0.5 bg-foreground"
          style={{ left: `${targetPercent}%` }}
        />
      </div>
      <p className="text-muted-foreground text-sm">
        <Trans>
          {adopted} of {total} activations run version {minVersion} or newer ({percent}%). The goal is {targetPercent}%.
        </Trans>
      </p>
      {left > 0 && (
        <p className="text-muted-foreground text-sm">
          <Trans>{left} still run an older version or report none.</Trans>
        </p>
      )}
      {withoutVersion > 0 && (
        <Notice tone="warning">
          <Trans>
            {withoutVersion} activations report no version. They keep the old root until your app sends its version.
          </Trans>
        </Notice>
      )}
    </div>
  );
}

function VersionForm({ productId, root }: { productId: string; root: ProductRoot }) {
  const { t } = useLingui();
  const id = useId();
  const refresh = useRefreshRotation();
  const withReauth = useReauth();
  const [version, setVersion] = useState(root.minVersion ?? "");
  const save = useMutation({
    mutationFn: () =>
      withReauth(() => api("PATCH", `/v1/products/${productId}/roots/${root.id}`, { minVersion: version.trim() })),
    onSuccess: refresh,
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    save.mutate();
  };
  return (
    <form onSubmit={submit} className="flex flex-col gap-2">
      <div className="flex flex-wrap items-end gap-2">
        <div className="w-full max-w-48">
          <Field
            label={t`Version that carries both keys`}
            htmlFor={id}
            error={fieldMessageOf(save.error, "minVersion")}
          >
            <Input
              id={id}
              name="minVersion"
              translate="no"
              autoComplete="off"
              placeholder="2.0.0…"
              required
              spellCheck={false}
              value={version}
              onChange={(event) => setVersion(event.target.value)}
            />
          </Field>
        </div>
        <Button type="submit" variant="outline" isLoading={save.isPending}>
          <Trans>Save version</Trans>
        </Button>
      </div>
      <FormError error={save.error} />
    </form>
  );
}

function AddRootForm({ productId, data }: { productId: string; data: ProductRoots }) {
  const { t } = useLingui();
  const id = useId();
  const refresh = useRefreshRotation();
  const withReauth = useReauth();
  const [publicKey, setPublicKey] = useState("");
  const isChain = data.trustMode === "chain";
  const add = useMutation({
    mutationFn: () =>
      withReauth(() => api("POST", `/v1/products/${productId}/roots`, isChain ? { publicKey: publicKey.trim() } : {})),
    onSuccess: refresh,
  });
  return (
    <div className="flex flex-col gap-2">
      {isChain && (
        <Field
          label={t`Public key of the new root`}
          htmlFor={id}
          hint={t`Create the root in the root app and paste its public key.`}
        >
          <Input
            id={id}
            name="publicKey"
            translate="no"
            autoComplete="off"
            spellCheck={false}
            value={publicKey}
            onChange={(event) => setPublicKey(event.target.value)}
          />
        </Field>
      )}
      <FormError error={add.error} />
      <Button className="w-fit" isLoading={add.isPending} onClick={() => add.mutate()}>
        <Trans>Add root</Trans>
      </Button>
    </div>
  );
}

function Step({
  number,
  title,
  state,
  children,
}: {
  number: number;
  title: ReactNode;
  state: "done" | "now" | "later";
  children: ReactNode;
}) {
  const tones = {
    done: "border-success bg-success text-background",
    now: "border-primary bg-primary text-primary-foreground",
    later: "border-border bg-background text-muted-foreground",
  } as const;
  return (
    <li aria-current={state === "now" ? "step" : undefined} className="relative flex gap-3 pb-6 last:pb-0">
      <span
        aria-hidden="true"
        className={`flex size-7 shrink-0 items-center justify-center rounded-full border text-sm tabular-nums ${tones[state]}`}
      >
        {number}
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-3 pt-0.5">
        <h3 className={state === "later" ? "text-muted-foreground text-sm" : "font-medium text-sm"}>{title}</h3>
        {state === "now" && children}
      </div>
    </li>
  );
}

function stateOf(step: RotationStep, current: RotationStep) {
  const position = ROTATION_STEPS.indexOf(step);
  const reached = ROTATION_STEPS.indexOf(current);
  if (position < reached) {
    return "done";
  }
  return position === reached ? "now" : "later";
}

function RotationSteps({
  productId,
  data,
  adoption,
  isLocked,
}: {
  productId: string;
  data: ProductRoots;
  adoption: RootAdoption | undefined;
  isLocked: boolean;
}) {
  const canManage = useCan("roots:manage", "write", "live") && !isLocked && !data.isImported;
  const [dialog, setDialog] = useState<"promote" | "retire" | null>(null);
  const { step, incoming, outgoing } = rotationOf(data.data);
  const measured = adoption?.roots.find((row) => row.rootId === incoming?.id);
  const snippet = publicKeySnippet(data.publicKeys);
  const bar = measured && adoption && <AdoptionBar adoption={measured} targetPercent={adoption.targetPercent} />;
  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <Trans>Change the root without cutting anyone off</Trans>
        </CardTitle>
      </CardHeader>
      <CardContent>
        <ol>
          <Step number={1} title={<Trans>Add a new root</Trans>} state={stateOf("add", step)}>
            <p className="text-muted-foreground text-sm">
              <Trans>The new root signs nothing until you promote it.</Trans>
            </p>
            {canManage && <AddRootForm productId={productId} data={data} />}
          </Step>
          <Step number={2} title={<Trans>Publish both keys in your app</Trans>} state={stateOf("publish", step)}>
            <figure className="flex items-start gap-2 rounded-lg border bg-muted/40 py-1 pr-1 pl-3">
              <figcaption className="sr-only">
                <Trans>Both public keys for your app</Trans>
              </figcaption>
              <pre translate="no" className="min-w-0 flex-1 overflow-x-auto py-2 font-mono text-xs leading-relaxed">
                {snippet}
              </pre>
              <CopyButton value={snippet} />
            </figure>
            {canManage && incoming && <VersionForm productId={productId} root={incoming} />}
          </Step>
          <Step number={3} title={<Trans>Measure adoption and promote</Trans>} state={stateOf("promote", step)}>
            {bar}
            <p className="text-muted-foreground text-sm">
              <Trans>
                Promoting certifies every issuer with the new root. Each activation keeps getting the certificate its
                version can verify.
              </Trans>
            </p>
            {canManage && incoming && (
              <>
                <VersionForm productId={productId} root={incoming} />
                <Button className="w-fit" onClick={() => setDialog("promote")}>
                  <Trans>Promote root</Trans>
                </Button>
              </>
            )}
          </Step>
          <Step number={4} title={<Trans>Retire the old root</Trans>} state={stateOf("retire", step)}>
            {bar}
            {data.brandsToResign > 0 && (
              <Notice tone="warning">
                <Trans>
                  {data.brandsToResign} signed brands still use a certificate of the old root. Sign them again before
                  you retire it.
                </Trans>
              </Notice>
            )}
            {canManage && step === "retire" && outgoing && (
              <Button className="w-fit" variant="outline" onClick={() => setDialog("retire")}>
                <Trans>Retire old root</Trans>
              </Button>
            )}
          </Step>
        </ol>
        {incoming && dialog === "promote" && (
          <PromoteDialog
            productId={productId}
            root={incoming}
            issuers={data.trustMode === "chain" ? data.issuers : []}
            adoption={measured}
            onClose={() => setDialog(null)}
          />
        )}
        {outgoing && dialog === "retire" && (
          <RetireDialog
            productId={productId}
            root={outgoing}
            adoption={measured}
            brandsToResign={data.brandsToResign}
            onClose={() => setDialog(null)}
          />
        )}
      </CardContent>
    </Card>
  );
}

function RootState({ root }: { root: ProductRoot }) {
  if (root.isCurrent) {
    return (
      <Badge tone="success" hasGlyph>
        <Trans>Current</Trans>
      </Badge>
    );
  }
  if (root.status === "active") {
    return (
      <Badge tone="neutral">
        <Trans>Active</Trans>
      </Badge>
    );
  }
  if (root.status === "retired") {
    return (
      <Badge tone="warning" hasGlyph>
        <Trans>Retired</Trans>
      </Badge>
    );
  }
  return (
    <Badge tone="destructive" hasGlyph>
      <Trans>Compromised</Trans>
    </Badge>
  );
}

function RootsTable({ roots }: { roots: readonly ProductRoot[] }) {
  const { t } = useLingui();
  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <Trans>Roots of this mode</Trans>
        </CardTitle>
      </CardHeader>
      <CardContent>
        <Table label={t`Roots of this mode`}>
          <TableHead>
            <tr>
              <Th>{t`Public key`}</Th>
              <Th>{t`State`}</Th>
              <Th>{t`Carried since version`}</Th>
              <Th>{t`Certificates end`}</Th>
            </tr>
          </TableHead>
          <tbody>
            {roots.map((root) => (
              <TableRow key={root.id}>
                <Td className="min-w-64">
                  <CopyField value={root.publicKey} label={t`Copy the public key`} />
                </Td>
                <Td>
                  <RootState root={root} />
                </Td>
                <Td>{root.minVersion ?? t`Every build`}</Td>
                <Td>{formatDateOrNever(root.certificatesUntil)}</Td>
              </TableRow>
            ))}
          </tbody>
        </Table>
      </CardContent>
    </Card>
  );
}

function ProductPanel({ productId, isLocked }: { productId: string; isLocked: boolean }) {
  const { t } = useLingui();
  const [mode] = useMode();
  const roots = useQuery(rootsQuery(productId, mode));
  const adoption = useQuery(adoptionQuery(productId, mode));
  if (!roots.data) {
    return <LoadingOrError error={roots.error} />;
  }
  if (roots.data.data.length === 0) {
    return <EmptyState icon={KeyRound} title={t`This mode has no root yet`} />;
  }
  return (
    <>
      {roots.data.isImported && (
        <Notice>
          <Trans>
            The roots of this product come from the package of its vendor. Import a new package to update them.
          </Trans>
        </Notice>
      )}
      <RotationSteps productId={productId} data={roots.data} adoption={adoption.data} isLocked={isLocked} />
      <RootsTable roots={roots.data.data} />
    </>
  );
}

function ProductPicker({ value, onChange }: { value: string; onChange: (id: string) => void }) {
  const { t } = useLingui();
  const id = useId();
  const vendorId = useVendorId();
  const products = useQuery(productsQuery(vendorId));
  return (
    <div className="max-w-sm">
      <Field label={t`Product`} htmlFor={id}>
        <Select id={id} value={value} onChange={(event) => onChange(event.target.value)}>
          {products.data?.map((product) => (
            <option key={product.id} value={product.id}>
              {product.name}
            </option>
          ))}
        </Select>
      </Field>
    </div>
  );
}

export function Page() {
  const { t } = useLingui();
  const vendorId = useVendorId();
  const products = useQuery(productsQuery(vendorId));
  const gate = useCapabilityGate("trust.rotation");
  const scoped = useProductScope();
  const [chosen, setChosen] = useState("");
  const productId = chosen || scoped || products.data?.[0]?.id || "";
  const isLocked = gate.isLocked;
  return (
    <div className="flex flex-col gap-6">
      <title>{t`Root rotation`}</title>
      <PageHeader
        icon={KeyRound}
        title={t`Root rotation`}
        description={t`Move a product to a new root while every installed version keeps working.`}
      />
      <EnterpriseLockCard capability="trust.rotation" feature={t`Root rotation`} />
      <FormError error={gate.error ?? products.error} />
      {(products.data?.length ?? 0) > 1 && <ProductPicker value={productId} onChange={setChosen} />}
      {productId && <ProductPanel productId={productId} isLocked={isLocked} />}
    </div>
  );
}
