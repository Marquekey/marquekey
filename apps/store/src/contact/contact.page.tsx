import { Trans, useLingui } from "@lingui/react/macro";
import { fieldMessageOf } from "@marquekey/ui/api-error.ts";
import { Button } from "@marquekey/ui/button.tsx";
import { EmptyState } from "@marquekey/ui/empty-state.tsx";
import { Field, FormError, Input, Notice, Textarea } from "@marquekey/ui/form.tsx";
import { Select } from "@marquekey/ui/select.tsx";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link, useParams } from "@tanstack/react-router";
import { Ban } from "lucide-react";
import { useId, useState } from "react";
import { api, hasCode } from "../infra/api.ts";
import { catalogQuery } from "../infra/queries.ts";

export const route = "/$slug/contact";

interface Form {
  name: string;
  email: string;
  company: string;
  planHint: string;
  message: string;
  website: string;
}

function Closed() {
  const { t } = useLingui();
  return (
    <EmptyState
      icon={Ban}
      isPageTitle
      title={t`Contact sales is not available`}
      description={<Trans>This team is not taking requests here right now.</Trans>}
    />
  );
}

export function Page() {
  const { t } = useLingui();
  const { slug } = useParams({ strict: false }) as { slug: string };
  const ids = { name: useId(), email: useId(), company: useId(), plan: useId(), message: useId() };
  const catalog = useQuery(catalogQuery(slug)).data;
  const [form, setForm] = useState<Form>({
    name: "",
    email: "",
    company: "",
    planHint: new URLSearchParams(window.location.search).get("plan") ?? "",
    message: "",
    website: "",
  });
  const send = useMutation({
    mutationFn: (value: Form) =>
      api("POST", `/v1/public/products/${encodeURIComponent(slug)}/sales-contacts`, {
        name: value.name,
        email: value.email,
        ...(value.company && { company: value.company }),
        ...(value.planHint && { planHint: value.planHint }),
        ...(value.message && { message: value.message }),
        ...(value.website && { website: value.website }),
      }),
  });
  const set = (patch: Partial<Form>) => setForm((current) => ({ ...current, ...patch }));
  const plans = catalog?.plans ?? [];
  const productName = catalog?.product.name ?? null;
  if (hasCode(send.error, "contact_sales_disabled") || (catalog && !catalog.contactSalesEnabled)) {
    return <Closed />;
  }
  return (
    <div className="mx-auto flex max-w-xl flex-col gap-6 py-6">
      <title>{t`Contact sales`}</title>
      <div>
        <h1 className="text-balance font-semibold text-[32px] leading-tight tracking-[-0.03em]">
          <Trans>Contact sales</Trans>
        </h1>
        <p className="mt-1 text-muted-foreground text-sm">
          {productName ? (
            <Trans>Tell us what you need for {productName} and the team will write back.</Trans>
          ) : (
            <Trans>Tell us what you need and the team will write back.</Trans>
          )}
        </p>
      </div>
      {send.isSuccess ? (
        <div className="flex flex-col gap-4">
          <Notice>
            <Trans>Thanks. We received your message and will reply to {form.email}.</Trans>
          </Notice>
          <Link to="/$slug" params={{ slug }} className="text-link text-sm underline-offset-4 hover:underline">
            <Trans>Back to the plans</Trans>
          </Link>
        </div>
      ) : (
        <form
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            send.mutate(form);
          }}
        >
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={t`Your name`} htmlFor={ids.name} error={fieldMessageOf(send.error, "name")}>
              <Input
                id={ids.name}
                autoComplete="name"
                required
                maxLength={200}
                value={form.name}
                onChange={(event) => set({ name: event.target.value })}
              />
            </Field>
            <Field label={t`Work email`} htmlFor={ids.email} error={fieldMessageOf(send.error, "email")}>
              <Input
                id={ids.email}
                type="email"
                autoComplete="email"
                spellCheck={false}
                required
                maxLength={320}
                value={form.email}
                onChange={(event) => set({ email: event.target.value })}
              />
            </Field>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={t`Company (optional)`} htmlFor={ids.company} error={fieldMessageOf(send.error, "company")}>
              <Input
                id={ids.company}
                autoComplete="organization"
                maxLength={200}
                value={form.company}
                onChange={(event) => set({ company: event.target.value })}
              />
            </Field>
            {plans.length > 0 && (
              <Field
                label={t`Plan you are interested in (optional)`}
                htmlFor={ids.plan}
                error={fieldMessageOf(send.error, "planHint")}
              >
                <Select id={ids.plan} value={form.planHint} onChange={(event) => set({ planHint: event.target.value })}>
                  <option value="">{t`Not sure yet`}</option>
                  {plans.map((plan) => (
                    <option key={plan.slug} value={plan.slug}>
                      {plan.name}
                    </option>
                  ))}
                </Select>
              </Field>
            )}
          </div>
          <Field label={t`Message (optional)`} htmlFor={ids.message} error={fieldMessageOf(send.error, "message")}>
            <Textarea
              id={ids.message}
              rows={5}
              maxLength={5000}
              value={form.message}
              onChange={(event) => set({ message: event.target.value })}
            />
          </Field>
          <div aria-hidden="true" className="absolute -left-[9999px] h-0 w-0 overflow-hidden">
            <label>
              <Trans>Leave this field empty</Trans>
              <input
                type="text"
                name="website"
                tabIndex={-1}
                autoComplete="off"
                value={form.website}
                onChange={(event) => set({ website: event.target.value })}
              />
            </label>
          </div>
          {hasCode(send.error, "sales_contact_rate_limited") ? (
            <FormError error={new Error(t`Too many requests from this address. Try again in an hour.`)} />
          ) : (
            send.isError && <FormError error={send.error} />
          )}
          <Button type="submit" size="lg" isLoading={send.isPending}>
            <Trans>Send message</Trans>
          </Button>
        </form>
      )}
    </div>
  );
}
