import { Trans, useLingui } from "@lingui/react/macro";
import { fieldMessageOf } from "@marquekey/ui/api-error.ts";
import { Button } from "@marquekey/ui/button.tsx";
import { ConfirmDialog } from "@marquekey/ui/confirm-dialog.tsx";
import { Field, FormError, Input, Notice } from "@marquekey/ui/form.tsx";
import { FormCard, FormSection } from "@marquekey/ui/form-section.tsx";
import { formatDate } from "@marquekey/ui/format.ts";
import { LoadingOrError } from "@marquekey/ui/page-state.tsx";
import { queryOptions, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
import { api } from "../infra/api.ts";
import { useReauth } from "../infra/reauth.tsx";

interface VendorSlug {
  slug: string;
  host: string | null;
  previousSlug: string | null;
  aliasUntil: string | null;
  isEditable: boolean;
  editableUntil: string | null;
}

const SLUG_KEY = ["vendor-slug"] as const;

export const slugQuery = queryOptions({
  queryKey: SLUG_KEY,
  queryFn: () => api<VendorSlug>("GET", "/v1/cloud/vendor/slug"),
  retry: false,
});

function domainOf(current: Pick<VendorSlug, "slug" | "host">): string | null {
  return current.host?.slice(current.slug.length + 1) ?? null;
}

export function addressOf(current: Pick<VendorSlug, "slug" | "host">, slug: string): string {
  const domain = domainOf(current);
  return domain ? `${slug}.${domain}` : slug;
}

function SlugForm({ current }: { current: VendorSlug }) {
  const { t } = useLingui();
  const withReauth = useReauth();
  const queryClient = useQueryClient();
  const slugId = useId();
  const [slug, setSlug] = useState(current.slug);
  const [isConfirming, setIsConfirming] = useState(false);
  const save = useMutation({
    mutationFn: () => withReauth(() => api<VendorSlug>("PUT", "/v1/cloud/vendor/slug", { slug })),
    onSuccess: (data) => queryClient.setQueryData(SLUG_KEY, data),
  });
  const domain = domainOf(current);
  const currentAddress = addressOf(current, current.slug);
  const nextAddress = addressOf(current, slug);
  const isChanged = slug !== current.slug && slug !== "";
  return (
    <>
      <FormCard
        id="vendor-slug"
        label={t`Address of the vendor`}
        onSubmit={(event) => {
          event.preventDefault();
          if (!isChanged) {
            return;
          }
          save.reset();
          setIsConfirming(true);
        }}
        actions={
          <Button type="submit" isLoading={save.isPending} disabled={!isChanged}>
            <Trans>Change address</Trans>
          </Button>
        }
      >
        <Field
          label={t`Slug`}
          htmlFor={slugId}
          error={fieldMessageOf(save.error, "slug")}
          hint={
            current.editableUntil
              ? t`You can change it once, until ${formatDate(current.editableUntil)}. The current address keeps working for the licenses already issued with it.`
              : undefined
          }
        >
          <div className="flex items-center gap-2">
            <Input
              id={slugId}
              name="slug"
              autoComplete="off"
              spellCheck={false}
              maxLength={63}
              pattern="[a-z0-9]([a-z0-9\-]{0,61}[a-z0-9])?"
              className="max-w-xs"
              value={slug}
              onChange={(event) => setSlug(event.target.value.toLowerCase())}
            />
            {domain && (
              <span className="text-muted-foreground text-sm" translate="no">
                .{domain}
              </span>
            )}
          </div>
        </Field>
        <FormError error={save.error} />
      </FormCard>
      <ConfirmDialog
        open={isConfirming}
        onClose={() => setIsConfirming(false)}
        title={t`Change the address to ${nextAddress}?`}
        description={
          <Trans>
            The address can change only once. The current one,{" "}
            <span translate="no" className="font-medium">
              {currentAddress}
            </span>
            , stays as an alias, so the licenses already issued with it keep working.
          </Trans>
        }
        confirmLabel={t`Change address`}
        confirmVariant="default"
        onConfirm={() => save.mutate()}
      />
    </>
  );
}

export function VendorSlugSection() {
  const { t } = useLingui();
  const slug = useQuery(slugQuery);
  return (
    <FormSection
      title={t`Address`}
      description={t`The address where your store, your portal and your licenses are served.`}
    >
      {!slug.data && <LoadingOrError error={slug.error} />}
      {slug.data?.isEditable && <SlugForm current={slug.data} />}
      {slug.data && !slug.data.isEditable && (
        <p className="text-sm">
          <span translate="no" className="font-medium">
            {slug.data.host ?? slug.data.slug}
          </span>
        </p>
      )}
      {slug.data?.previousSlug && slug.data.aliasUntil && (
        <Notice tone="warning">
          <Trans>
            The old address <span translate="no">{slug.data.previousSlug}</span> keeps serving your vendor until{" "}
            {formatDate(slug.data.aliasUntil)}, so licenses issued with it keep working. Nobody else can take it.
          </Trans>
        </Notice>
      )}
    </FormSection>
  );
}
