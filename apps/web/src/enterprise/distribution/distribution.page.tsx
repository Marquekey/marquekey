import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import type { Permission } from "@marquekey/platform/roles";
import { Badge } from "@marquekey/ui/badge.tsx";
import { Button } from "@marquekey/ui/button.tsx";
import { Card, CardContent, CardHeader, CardTitle } from "@marquekey/ui/card.tsx";
import { ConfirmDialog } from "@marquekey/ui/confirm-dialog.tsx";
import { CopyField } from "@marquekey/ui/copy-button.tsx";
import { Field, FormError, Notice } from "@marquekey/ui/form.tsx";
import { formatDateOrNever } from "@marquekey/ui/format.ts";
import { PageHeader } from "@marquekey/ui/page-header.tsx";
import { type RowAction, RowActions } from "@marquekey/ui/row-actions.tsx";
import { Select } from "@marquekey/ui/select.tsx";
import { Table, TableHead, TableRow, TableState, Td, Th } from "@marquekey/ui/table.tsx";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Download, FileSignature, History, Pencil, Stamp } from "lucide-react";
import { useId, useState } from "react";
import { EnterpriseLockCard, useCapabilityGate } from "../../capabilities/capabilities.gate.tsx";
import { api, hasCode } from "../../infra/api.ts";
import { useAllows, useCan } from "../../infra/can.ts";
import { LoadMore } from "../../infra/load-more.tsx";
import { useMode } from "../../infra/mode.ts";
import { itemsOf } from "../../infra/paged.ts";
import type { NavEntry } from "../../infra/pages.ts";
import { productsQuery } from "../../infra/product.queries.ts";
import { useProductScope, useVendorId } from "../../infra/product-scope.ts";
import { useReauth } from "../../infra/reauth.tsx";
import {
  BrandDialog,
  HistoryDialog,
  IssuerCertificateDialog,
  RootSignatureDialog,
  SchemaDialog,
} from "./distribution.dialogs.tsx";
import {
  brandsQuery,
  DISTRIBUTION_KEY,
  type DistributionBrand,
  type DistributionIssuer,
  downloadBundle,
  issuersQuery,
  rootSignatureRequest,
  schemasQuery,
} from "./distribution.queries.ts";

export const route = "/sales/distribution";

export const permission: Permission = "distribution:manage";

export const nav: NavEntry = {
  section: "enterprise",
  label: msg`Distribution brands`,
  icon: Stamp,
  capability: "resellers.brands",
};

type EditTarget = DistributionBrand | "new";

function IssuerCard({
  productId,
  issuer,
  isLocked,
}: {
  productId: string;
  issuer: DistributionIssuer | null;
  isLocked: boolean;
}) {
  const { t } = useLingui();
  const canSign = useCan("roots:manage", "write", "live");
  const queryClient = useQueryClient();
  const withReauth = useReauth();
  const [isInstalling, setIsInstalling] = useState(false);
  const [isRevoking, setIsRevoking] = useState(false);
  const refresh = () => queryClient.invalidateQueries({ queryKey: DISTRIBUTION_KEY });
  const create = useMutation({
    mutationFn: () => withReauth(() => api("POST", "/v1/distribution/issuers", { productId })),
    onSuccess: refresh,
    onError: (error) => {
      if (hasCode(error, "certificate_missing")) {
        setIsInstalling(true);
      }
    },
  });
  const revoke = useMutation({
    mutationFn: (kid: string) => withReauth(() => api("POST", `/v1/distribution/issuers/${kid}/revoke`)),
    onSuccess: async () => {
      setIsRevoking(false);
      await refresh();
    },
  });
  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <Trans>Distribution issuer</Trans>
        </CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {issuer ? (
          <dl className="grid gap-x-6 gap-y-1 text-sm sm:grid-cols-[auto_1fr]">
            <dt className="text-muted-foreground">
              <Trans>Key</Trans>
            </dt>
            <dd className="min-w-0 break-all font-mono text-xs">{issuer.kid}</dd>
            <dt className="text-muted-foreground">
              <Trans>Signs in</Trans>
            </dt>
            <dd>{issuer.custody === "root_app" ? <Trans>The root app</Trans> : <Trans>This server</Trans>}</dd>
            <dt className="text-muted-foreground">
              <Trans>Valid until</Trans>
            </dt>
            <dd className="tabular-nums">{formatDateOrNever(issuer.exp)}</dd>
          </dl>
        ) : (
          <p className="text-muted-foreground text-sm">
            <Trans>
              Brands need an issuer that signs only brands. It can never sign licenses, and your product accepts it
              because your root certifies it.
            </Trans>
          </p>
        )}
        {canSign && (
          <div className="flex flex-wrap gap-2">
            {!isLocked && (
              <Button variant="secondary" isLoading={create.isPending} onClick={() => create.mutate()}>
                {issuer ? <Trans>Replace issuer</Trans> : <Trans>Create issuer</Trans>}
              </Button>
            )}
            {issuer && (
              <Button variant="destructive" onClick={() => setIsRevoking(true)}>
                <Trans>Revoke issuer</Trans>
              </Button>
            )}
          </div>
        )}
        {!hasCode(create.error, "certificate_missing") && <FormError error={create.error} />}
      </CardContent>
      {isInstalling && <IssuerCertificateDialog productId={productId} onClose={() => setIsInstalling(false)} />}
      <ConfirmDialog
        open={isRevoking}
        onClose={() => setIsRevoking(false)}
        title={t`Revoke this issuer?`}
        description={t`Instances that refresh stop accepting every brand it signed. Create a new issuer and sign your brands again.`}
        confirmLabel={t`Revoke issuer`}
        onConfirm={() => issuer && revoke.mutate(issuer.kid)}
        isPending={revoke.isPending}
        error={revoke.error}
      />
    </Card>
  );
}

export function SignedBundle({ brandId, version, bundle }: { brandId: string; version: number; bundle: string }) {
  const { t } = useLingui();
  const download = useMutation({ mutationFn: () => downloadBundle(brandId, version) });
  return (
    <div className="flex flex-col gap-2">
      <Notice>
        <Trans>Brand signed. Embed the bundle and its assets in your build or installer.</Trans>
      </Notice>
      <CopyField value={bundle} label={t`Copy the bundle`} />
      <div>
        <Button variant="secondary" isLoading={download.isPending} onClick={() => download.mutate()}>
          <Trans>Download .zip</Trans>
        </Button>
      </div>
      <FormError error={download.error} />
    </div>
  );
}

function BrandRow({
  brand,
  isLocked,
  canEdit,
  canSignBrand,
  onEdit,
  onHistory,
  onSigned,
  onRootSignature,
}: {
  brand: DistributionBrand;
  isLocked: boolean;
  canEdit: boolean;
  canSignBrand: boolean;
  onEdit: () => void;
  onHistory: () => void;
  onSigned: (bundle: string) => void;
  onRootSignature: (request: unknown) => void;
}) {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const sign = useMutation({
    mutationFn: () => api<{ bundle: string }>("POST", `/v1/distribution/brands/${brand.id}/sign`, {}),
    onSuccess: async ({ bundle }) => {
      onSigned(bundle);
      await queryClient.invalidateQueries({ queryKey: DISTRIBUTION_KEY });
    },
    onError: (error) => {
      const request = rootSignatureRequest(error);
      if (request) {
        onRootSignature(request);
      }
    },
  });
  const download = useMutation({ mutationFn: () => downloadBundle(brand.id, brand.currentVersion) });
  const { current } = brand;
  const actions: RowAction[] = [
    { label: t`History`, icon: History, onSelect: onHistory },
    ...(canEdit && !isLocked ? [{ label: t`Edit`, icon: Pencil, onSelect: onEdit }] : []),
    ...(canSignBrand && !isLocked
      ? [{ label: t`Sign this version`, icon: FileSignature, onSelect: () => sign.mutate() }]
      : []),
    ...(current.isSigned ? [{ label: t`Download .zip`, icon: Download, onSelect: () => download.mutate() }] : []),
  ];
  const failure = rootSignatureRequest(sign.error) ? null : (sign.error ?? download.error);
  return (
    <TableRow>
      <Td>
        <span className="font-medium">{brand.name}</span>
        {failure ? <FormError error={failure} /> : null}
      </Td>
      <Td className="hidden text-sm tabular-nums sm:table-cell">{current.version}</Td>
      <Td>
        <Badge tone={current.isSigned ? "success" : "warning"}>
          {current.isSigned ? <Trans>Signed</Trans> : <Trans>Not signed</Trans>}
        </Badge>
      </Td>
      <Td className="hidden text-sm tabular-nums sm:table-cell">
        {current.isSigned ? formatDateOrNever(current.exp) : null}
      </Td>
      <Td align="end">
        <RowActions label={t`Actions for ${brand.name}`} actions={actions} />
      </Td>
    </TableRow>
  );
}

function ProductPanel({ productId, isLocked }: { productId: string; isLocked: boolean }) {
  const { t } = useLingui();
  const [mode] = useMode();
  const canDefineSchema = useAllows("distribution.createSchema", productId);
  const canCreateBrand = useAllows("distribution.createBrand", productId);
  const canEditBrand = useAllows("distribution.updateBrand", productId);
  const canSignBrand = useAllows("distribution.signBrand", productId);
  const canRestoreBrand = useAllows("distribution.restoreBrand", productId);
  const issuers = useQuery(issuersQuery(productId, mode));
  const schemas = useQuery(schemasQuery(productId, mode));
  const brands = useInfiniteQuery(brandsQuery(productId, mode));
  const items = itemsOf(brands.data);
  const [isEditingSchema, setIsEditingSchema] = useState(false);
  const [editing, setEditing] = useState<EditTarget | null>(null);
  const [history, setHistory] = useState<DistributionBrand | null>(null);
  const [rootRequest, setRootRequest] = useState<{ brand: DistributionBrand; request: unknown } | null>(null);
  const [signed, setSigned] = useState<{ brandId: string; version: number; bundle: string } | null>(null);
  const latest = schemas.data?.data[0] ?? null;
  const active = issuers.data?.data.find((issuer) => issuer.status === "active") ?? null;
  return (
    <div className="flex flex-col gap-6">
      <div className="grid gap-6 lg:grid-cols-2">
        <IssuerCard productId={productId} issuer={active} isLocked={isLocked} />
        <Card>
          <CardHeader>
            <CardTitle>
              <Trans>Brand schema</Trans>
            </CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-3">
            <p className="text-muted-foreground text-sm">
              {latest ? (
                <Trans>
                  Version {latest.version}, with {Object.keys(latest.assetSlots).length} asset slots.
                </Trans>
              ) : (
                <Trans>Define what a brand of this product holds before you create one.</Trans>
              )}
            </p>
            {canDefineSchema && !isLocked && (
              <div>
                <Button variant="secondary" onClick={() => setIsEditingSchema(true)}>
                  {latest ? <Trans>New version</Trans> : <Trans>Define schema</Trans>}
                </Button>
              </div>
            )}
            <FormError error={schemas.error ?? issuers.error} />
          </CardContent>
        </Card>
      </div>
      {signed && <SignedBundle brandId={signed.brandId} version={signed.version} bundle={signed.bundle} />}
      <div className="flex items-center justify-between gap-3">
        <h2 className="font-semibold text-base">
          <Trans>Brands</Trans>
        </h2>
        {canCreateBrand && !isLocked && (
          <Button disabled={!latest} onClick={() => setEditing("new")}>
            <Trans>New brand</Trans>
          </Button>
        )}
      </div>
      <Table label={t`Distribution brands`}>
        <TableHead>
          <tr>
            <Th>
              <Trans>Brand</Trans>
            </Th>
            <Th className="hidden sm:table-cell">
              <Trans>Version</Trans>
            </Th>
            <Th>
              <Trans>Status</Trans>
            </Th>
            <Th className="hidden sm:table-cell">
              <Trans>Valid until</Trans>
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
            isLoading={brands.isPending}
            error={brands.error}
            isEmpty={items.length === 0}
            emptyIcon={Stamp}
            emptyTitle={t`No distribution brands in this mode`}
            emptyDescription={t`Sign a brand so your product can verify it offline.`}
          />
          {items.map((brand) => (
            <BrandRow
              key={brand.id}
              brand={brand}
              isLocked={isLocked}
              canEdit={canEditBrand}
              canSignBrand={canSignBrand}
              onEdit={() => setEditing(brand)}
              onHistory={() => setHistory(brand)}
              onSigned={(bundle) => setSigned({ brandId: brand.id, version: brand.currentVersion, bundle })}
              onRootSignature={(request) => setRootRequest({ brand, request })}
            />
          ))}
        </tbody>
      </Table>
      <LoadMore list={brands} />
      {isEditingSchema && (
        <SchemaDialog productId={productId} latest={latest} onClose={() => setIsEditingSchema(false)} />
      )}
      {editing && latest && (
        <BrandDialog
          productId={productId}
          schema={latest}
          brand={editing === "new" ? null : editing}
          onClose={() => setEditing(null)}
        />
      )}
      {history && (
        <HistoryDialog brand={history} canRestore={canRestoreBrand && !isLocked} onClose={() => setHistory(null)} />
      )}
      {rootRequest && (
        <RootSignatureDialog
          brand={rootRequest.brand}
          request={rootRequest.request}
          onClose={() => setRootRequest(null)}
        />
      )}
    </div>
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
  const gate = useCapabilityGate("resellers.brands");
  const scoped = useProductScope();
  const [chosen, setChosen] = useState("");
  const productId = chosen || scoped || products.data?.[0]?.id || "";
  const isLocked = gate.isLocked;
  return (
    <div className="flex flex-col gap-6">
      <title>{t`Distribution brands`}</title>
      <PageHeader
        icon={Stamp}
        title={t`Distribution brands`}
        description={t`Brands your product verifies offline, signed by an issuer that can only sign brands.`}
      />
      <EnterpriseLockCard capability="resellers.brands" feature={t`Signed distribution brand`} />
      <FormError error={gate.error ?? products.error} />
      {(products.data?.length ?? 0) > 1 && <ProductPicker value={productId} onChange={setChosen} />}
      {productId && <ProductPanel productId={productId} isLocked={isLocked} />}
    </div>
  );
}
