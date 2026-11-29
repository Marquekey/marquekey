import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import type { Permission } from "@marquekey/platform/roles";
import { fieldMessageOf } from "@marquekey/ui/api-error.ts";
import { Badge } from "@marquekey/ui/badge.tsx";
import { Button } from "@marquekey/ui/button.tsx";
import { Dialog } from "@marquekey/ui/dialog.tsx";
import { Checkbox, Field, FormError, Input } from "@marquekey/ui/form.tsx";
import { formatDate } from "@marquekey/ui/format.ts";
import { PageHeader } from "@marquekey/ui/page-header.tsx";
import { Select } from "@marquekey/ui/select.tsx";
import { Table, TableHead, TableRow, TableState, Td, Th } from "@marquekey/ui/table.tsx";
import { useInfiniteQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { Package } from "lucide-react";
import { useId, useState } from "react";
import { usePlanFull } from "../billing/billing.room.ts";
import { api } from "../infra/api.ts";
import { useCan, useCanAsVendor } from "../infra/can.ts";
import { LinkButton } from "../infra/link-button.tsx";
import { LoadMore } from "../infra/load-more.tsx";
import { itemsOf } from "../infra/paged.ts";
import type { NavEntry } from "../infra/pages.ts";
import { slugOf, useSaleModeLabels } from "./products.labels.ts";
import { PRODUCTS_KEY, type Product, productListQuery, type SaleMode } from "./products.queries.ts";

export const route = "/products";

export const permission: Permission = "products:manage";

export const nav: NavEntry = { section: "products", label: msg`Products`, icon: Package };

function CreateProductDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const canManage = useCanAsVendor("products:manage");
  const { t } = useLingui();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const nameId = useId();
  const slugId = useId();
  const saleId = useId();
  const saleLabels = useSaleModeLabels();
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [isSlugEdited, setIsSlugEdited] = useState(false);
  const [saleMode, setSaleMode] = useState<SaleMode>("hybrid");
  const create = useMutation({
    mutationFn: () =>
      api<Product>("POST", "/v1/products", { name, slug: isSlugEdited ? slug : slugOf(name), saleMode }),
    onSuccess: async (product) => {
      await queryClient.invalidateQueries({ queryKey: PRODUCTS_KEY });
      close();
      await navigate({ to: `/products/${product.id}` });
    },
  });
  const close = () => {
    setName("");
    setSlug("");
    setIsSlugEdited(false);
    create.reset();
    onClose();
  };
  return (
    <Dialog
      open={open}
      onClose={close}
      title={t`New product`}
      description={t`A product is the software you license. It gets its own catalog, plans, keys and test and live modes.`}
    >
      <form
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          create.mutate();
        }}
      >
        <Field label={t`Name`} htmlFor={nameId} error={fieldMessageOf(create.error, "name")}>
          <Input
            id={nameId}
            required
            maxLength={100}
            autoComplete="off"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </Field>
        <Field
          label={t`Slug`}
          htmlFor={slugId}
          error={fieldMessageOf(create.error, "slug")}
          hint={t`Lowercase letters, numbers and hyphens. It appears in license documents and cannot change later.`}
        >
          <Input
            id={slugId}
            required
            minLength={2}
            maxLength={40}
            pattern="[a-z0-9]+(-[a-z0-9]+)*"
            autoComplete="off"
            spellCheck={false}
            value={isSlugEdited ? slug : slugOf(name)}
            onChange={(e) => {
              setSlug(e.target.value);
              setIsSlugEdited(true);
            }}
          />
        </Field>
        <Field label={t`How you sell`} htmlFor={saleId} error={fieldMessageOf(create.error, "saleMode")}>
          <Select id={saleId} value={saleMode} onChange={(e) => setSaleMode(e.target.value as SaleMode)}>
            {(Object.keys(saleLabels) as SaleMode[]).map((mode) => (
              <option key={mode} value={mode}>
                {saleLabels[mode]}
              </option>
            ))}
          </Select>
        </Field>
        <FormError error={create.error} />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" onClick={close}>
            <Trans>Cancel</Trans>
          </Button>
          <Button type="submit" disabled={!canManage} isLoading={create.isPending}>
            <Trans>Create product</Trans>
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

export function Page() {
  const { t } = useLingui();
  const canManage = useCanAsVendor("products:manage");
  const canOnboard = useCan("onboarding:manage");
  const isPlanFull = usePlanFull("products");
  const [isCreating, setIsCreating] = useState(false);
  const [showArchived, setShowArchived] = useState(false);
  const products = useInfiniteQuery(productListQuery(showArchived));
  const items = itemsOf(products.data);
  const saleLabels = useSaleModeLabels();
  return (
    <>
      <title>{t`Products`}</title>
      <PageHeader
        icon={Package}
        title={t`Products`}
        description={t`The software you license. Each product has its own catalog, plans, keys and modes.`}
        actions={
          <>
            <Checkbox
              label={t`Show archived`}
              checked={showArchived}
              onChange={(event) => setShowArchived(event.target.checked)}
            />
            {canOnboard && (
              <LinkButton to="/onboarding" variant="outline">
                <Trans>Guided setup</Trans>
              </LinkButton>
            )}
            {canManage &&
              (isPlanFull ? (
                <LinkButton to="/billing">
                  <Trans>Upgrade your plan to add products</Trans>
                </LinkButton>
              ) : (
                <Button onClick={() => setIsCreating(true)}>
                  <Trans>New product</Trans>
                </Button>
              ))}
          </>
        }
      />
      <Table label={t`Products`}>
        <TableHead>
          <tr>
            <Th>
              <Trans>Name</Trans>
            </Th>
            <Th>
              <Trans>Slug</Trans>
            </Th>
            <Th>
              <Trans>How you sell</Trans>
            </Th>
            <Th>
              <Trans>Live mode</Trans>
            </Th>
            <Th>
              <Trans>Created</Trans>
            </Th>
          </tr>
        </TableHead>
        <tbody>
          <TableState
            columns={5}
            isLoading={products.isPending}
            error={products.error}
            isEmpty={items.length === 0}
            emptyIcon={Package}
            emptyTitle={t`No products yet`}
            emptyDescription={t`Create your first product to define its features, plans and keys.`}
            emptyAction={
              canManage &&
              !isPlanFull && (
                <Button onClick={() => setIsCreating(true)}>
                  <Trans>New product</Trans>
                </Button>
              )
            }
          />
          {items.map((product) => {
            const live = product.modes.find((mode) => mode.mode === "live");
            return (
              <TableRow key={product.id}>
                <Td className="break-words font-medium">
                  <Link to={`/products/${product.id}`} className="underline-offset-4 hover:underline">
                    {product.name}
                  </Link>
                  {product.archivedAt && (
                    <Badge tone="neutral" className="ml-2">
                      <Trans>Archived</Trans>
                    </Badge>
                  )}
                </Td>
                <Td>
                  <code translate="no" className="font-mono text-xs">
                    {product.slug}
                  </code>
                </Td>
                <Td>{saleLabels[product.saleMode]}</Td>
                <Td>
                  {live?.wentLiveAt ? (
                    <Badge tone="success" hasGlyph>
                      <Trans>Live</Trans>
                    </Badge>
                  ) : (
                    <Badge tone="warning" hasGlyph>
                      <Trans>Test only</Trans>
                    </Badge>
                  )}
                </Td>
                <Td className="whitespace-nowrap">{formatDate(product.createdAt)}</Td>
              </TableRow>
            );
          })}
        </tbody>
      </Table>
      <LoadMore list={products} />
      <CreateProductDialog open={isCreating} onClose={() => setIsCreating(false)} />
    </>
  );
}
