import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { formatMoney, parseMoney } from "@marquekey/platform/money";
import type { Permission } from "@marquekey/platform/roles";
import { fieldMessageOf } from "@marquekey/ui/api-error.ts";
import { Badge } from "@marquekey/ui/badge.tsx";
import { Button } from "@marquekey/ui/button.tsx";
import { ConfirmDialog } from "@marquekey/ui/confirm-dialog.tsx";
import { Dialog } from "@marquekey/ui/dialog.tsx";
import { Checkbox, Field, FormError, Input, Textarea } from "@marquekey/ui/form.tsx";
import { formatDate } from "@marquekey/ui/format.ts";
import { PageHeader } from "@marquekey/ui/page-header.tsx";
import { Select } from "@marquekey/ui/select.tsx";
import { useSingleFlight } from "@marquekey/ui/single-flight.ts";
import { Table, TableHead, TableRow, TableState, Td, Th } from "@marquekey/ui/table.tsx";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link2 } from "lucide-react";
import { useId, useState } from "react";
import { activeCustomersQuery, customerQuery } from "../customers/customers.queries.ts";
import { api } from "../infra/api.ts";
import { useCan, useCanOn } from "../infra/can.ts";
import { LoadMore } from "../infra/load-more.tsx";
import { itemsOf } from "../infra/paged.ts";
import type { NavEntry } from "../infra/pages.ts";
import { useProductScope } from "../infra/product-scope.ts";
import { SearchSelect } from "../infra/search-select.tsx";
import { SecretShownOnce } from "../infra/secret-shown-once.tsx";
import { CustomerName, useNames } from "../licenses/licenses.names.tsx";
import {
  type Interval,
  PAYMENT_LINKS_KEY,
  type PaymentLink,
  type PaymentLinkCreated,
  type PaymentLinkStatus,
  type PaymentLinkTerm,
  paymentLinksQuery,
} from "./payment-links.queries.ts";

export const route = "/sales/payment-links";

export const permission: Permission = "payment_links:manage";

export const nav: NavEntry = { section: "sales", label: msg`Payment links`, icon: Link2 };

const STATUS_TONE = { open: "success", paid: "neutral", expired: "warning", canceled: "neutral" } as const;
const INTERVALS: Interval[] = ["P1M", "P3M", "P6M", "P1Y"];
const DEFAULT_CURRENCY = "usd";

function useLabels() {
  const { t } = useLingui();
  return {
    status: { open: t`Open`, paid: t`Paid`, expired: t`Expired`, canceled: t`Canceled` },
    term: { subscription: t`Subscription`, fixed: t`Fixed term, paid once`, perpetual: t`Perpetual, paid once` },
    interval: { P1M: t`1 month`, P3M: t`3 months`, P6M: t`6 months`, P1Y: t`1 year` },
  } satisfies {
    status: Record<PaymentLinkStatus, string>;
    term: Record<PaymentLinkTerm, string>;
    interval: Record<Interval, string>;
  };
}

function LinkShownOnce({ created, onDone }: { created: PaymentLinkCreated; onDone: () => void }) {
  const { t } = useLingui();
  return (
    <div className="flex flex-col gap-4">
      <SecretShownOnce
        label={t`Payment link`}
        value={created.url}
        description={
          <Trans>
            Copy it now: only a hash is kept, so it cannot be shown again. Resend creates a new link and the old one
            stops working.
          </Trans>
        }
      />
      <Button className="self-end" onClick={onDone}>
        <Trans>Done</Trans>
      </Button>
    </div>
  );
}

function CreateLinkDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { t, i18n } = useLingui();
  const canManage = useCan("payment_links:manage");
  const labels = useLabels();
  const productId = useProductScope();
  const names = useNames();
  const queryClient = useQueryClient();
  const ids = {
    customer: useId(),
    contact: useId(),
    plan: useId(),
    term: useId(),
    interval: useId(),
    amount: useId(),
    currency: useId(),
    activations: useId(),
    description: useId(),
    days: useId(),
  };
  const [customerId, setCustomerId] = useState("");
  const [contactId, setContactId] = useState("");
  const [planId, setPlanId] = useState("");
  const [term, setTerm] = useState<PaymentLinkTerm>("fixed");
  const [interval, setInterval] = useState<Interval>("P1Y");
  const [amount, setAmount] = useState("");
  const [currency, setCurrency] = useState(DEFAULT_CURRENCY);
  const [maxActivations, setMaxActivations] = useState("");
  const [description, setDescription] = useState("");
  const [days, setDays] = useState("");
  const [sendEmail, setSendEmail] = useState(true);
  const customer = useQuery({ ...customerQuery(customerId), enabled: customerId !== "" });
  const plans = names.plans.filter((plan) => !plan.archivedAt && (productId === null || plan.productId === productId));
  const minorAmount = parseMoney(amount, currency);
  let amountHint = t`What the customer pays each time.`;
  if (amount.trim() !== "") {
    amountHint =
      minorAmount === null
        ? t`Write the amount with at most one separator and no thousands separators, like 1500 or 1500.50.`
        : t`The customer will be charged ${formatMoney(minorAmount, currency, i18n.locale)} each time.`;
  }
  const create = useMutation({
    mutationFn: () =>
      api<PaymentLinkCreated>("POST", "/v1/payment-links", {
        customerId,
        contactEmail: customer.data?.contacts.find((contact) => contact.id === contactId)?.email,
        planId,
        term,
        ...(term === "perpetual" ? {} : { interval }),
        amount: minorAmount,
        currency: currency.trim().toLowerCase(),
        ...(maxActivations.trim() === "" ? {} : { maxActivations: Number(maxActivations) }),
        ...(description.trim() === "" ? {} : { description: description.trim() }),
        ...(days.trim() === "" ? {} : { expiresInDays: Number(days) }),
        sendEmail,
      }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: PAYMENT_LINKS_KEY }),
  });
  const once = useSingleFlight();
  const close = () => {
    setCustomerId("");
    setContactId("");
    setPlanId("");
    setAmount("");
    setMaxActivations("");
    setDescription("");
    setDays("");
    setSendEmail(true);
    create.reset();
    onClose();
  };
  return (
    <Dialog
      open={open}
      onClose={close}
      title={t`Create a payment link`}
      description={t`The contact signs in with their email and pays the negotiated price. The license is issued on payment.`}
    >
      {create.data ? (
        <LinkShownOnce created={create.data} onDone={close} />
      ) : (
        <form
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            once(() => create.mutateAsync());
          }}
        >
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={t`Customer`} htmlFor={ids.customer} error={fieldMessageOf(create.error, "customerId")}>
              <SearchSelect
                id={ids.customer}
                isRequired
                query={activeCustomersQuery}
                value={customerId}
                onChange={(value) => {
                  setCustomerId(value);
                  setContactId("");
                }}
                optionLabel={(item) => item.name}
                placeholder={t`Choose a customer`}
                searchLabel={t`Search customers`}
              />
            </Field>
            <Field
              label={t`Send to`}
              htmlFor={ids.contact}
              error={fieldMessageOf(create.error, "contactEmail")}
              hint={t`Only this contact can pay the link.`}
            >
              <Select
                id={ids.contact}
                required
                disabled={customerId === ""}
                value={contactId}
                onChange={(event) => setContactId(event.target.value)}
              >
                <option value="">{t`Choose a contact`}</option>
                {(customer.data?.contacts ?? []).map((contact) => (
                  <option key={contact.id} value={contact.id}>
                    {contact.name ? `${contact.name} (${contact.email})` : contact.email}
                  </option>
                ))}
              </Select>
            </Field>
          </div>
          <Field label={t`Plan`} htmlFor={ids.plan} error={fieldMessageOf(create.error, "planId")}>
            <Select id={ids.plan} required isSearchable value={planId} onChange={(e) => setPlanId(e.target.value)}>
              <option value="">{t`Choose a plan`}</option>
              {plans.map((plan) => (
                <option key={plan.id} value={plan.id}>
                  {plan.isSystem ? t`Custom` : plan.name}
                </option>
              ))}
            </Select>
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={t`Billing`} htmlFor={ids.term} error={fieldMessageOf(create.error, "term")}>
              <Select id={ids.term} value={term} onChange={(e) => setTerm(e.target.value as PaymentLinkTerm)}>
                {(Object.keys(labels.term) as PaymentLinkTerm[]).map((key) => (
                  <option key={key} value={key}>
                    {labels.term[key]}
                  </option>
                ))}
              </Select>
            </Field>
            {term !== "perpetual" && (
              <Field
                label={term === "subscription" ? t`Renews every` : t`Covers`}
                htmlFor={ids.interval}
                error={fieldMessageOf(create.error, "interval")}
              >
                <Select id={ids.interval} value={interval} onChange={(e) => setInterval(e.target.value as Interval)}>
                  {INTERVALS.map((key) => (
                    <option key={key} value={key}>
                      {labels.interval[key]}
                    </option>
                  ))}
                </Select>
              </Field>
            )}
          </div>
          <div className="grid gap-4 sm:grid-cols-[1fr_8rem]">
            <Field
              label={t`Negotiated price`}
              htmlFor={ids.amount}
              error={fieldMessageOf(create.error, "amount")}
              hint={amountHint}
            >
              <Input
                id={ids.amount}
                required
                inputMode="decimal"
                autoComplete="off"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
              />
            </Field>
            <Field label={t`Currency`} htmlFor={ids.currency} error={fieldMessageOf(create.error, "currency")}>
              <Input
                id={ids.currency}
                required
                maxLength={3}
                pattern="[A-Za-z]{3}"
                autoComplete="off"
                spellCheck={false}
                value={currency}
                onChange={(e) => setCurrency(e.target.value)}
              />
            </Field>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field
              label={t`Activations`}
              htmlFor={ids.activations}
              error={fieldMessageOf(create.error, "maxActivations")}
              hint={t`Empty uses the plan default.`}
            >
              <Input
                id={ids.activations}
                inputMode="numeric"
                autoComplete="off"
                value={maxActivations}
                onChange={(e) => setMaxActivations(e.target.value)}
              />
            </Field>
            <Field
              label={t`Link valid for (days)`}
              htmlFor={ids.days}
              error={fieldMessageOf(create.error, "expiresInDays")}
              hint={t`Empty uses the default setting.`}
            >
              <Input
                id={ids.days}
                inputMode="numeric"
                autoComplete="off"
                value={days}
                onChange={(e) => setDays(e.target.value)}
              />
            </Field>
          </div>
          <Field
            label={t`Note for the customer`}
            htmlFor={ids.description}
            error={fieldMessageOf(create.error, "description")}
          >
            <Textarea
              id={ids.description}
              maxLength={1000}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />
          </Field>
          <Checkbox
            label={t`Email the link to the contact`}
            checked={sendEmail}
            onChange={(e) => setSendEmail(e.target.checked)}
          />
          <FormError error={create.error} />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={close}>
              <Trans>Cancel</Trans>
            </Button>
            <Button type="submit" disabled={!canManage || minorAmount === null} isLoading={create.isPending}>
              <Trans>Create link</Trans>
            </Button>
          </div>
        </form>
      )}
    </Dialog>
  );
}

export function Page() {
  const { t, i18n } = useLingui();
  const labels = useLabels();
  const names = useNames();
  const productId = useProductScope();
  const canManage = useCan("payment_links:manage");
  const canManageOn = useCanOn();
  const queryClient = useQueryClient();
  const [status, setStatus] = useState<PaymentLinkStatus | "">("");
  const [isCreating, setIsCreating] = useState(false);
  const [canceling, setCanceling] = useState<PaymentLink | null>(null);
  const [resending, setResending] = useState<PaymentLink | null>(null);
  const links = useInfiniteQuery(paymentLinksQuery(productId, status));
  const items = itemsOf(links.data);
  const refresh = () => queryClient.invalidateQueries({ queryKey: PAYMENT_LINKS_KEY });
  const cancel = useMutation({
    mutationFn: (link: PaymentLink) => api("POST", `/v1/payment-links/${link.id}/cancel`),
    onSuccess: async () => {
      setCanceling(null);
      await refresh();
    },
  });
  const resend = useMutation({
    mutationFn: (link: PaymentLink) => api<PaymentLinkCreated>("POST", `/v1/payment-links/${link.id}/resend`),
    onSuccess: async () => {
      setResending(null);
      await refresh();
    },
  });
  return (
    <>
      <title>{t`Payment links`}</title>
      <PageHeader
        icon={Link2}
        title={t`Payment links`}
        description={t`Quotes with a negotiated price. Each link opens a fresh checkout and issues a sales license when paid.`}
        actions={
          canManage && (
            <Button onClick={() => setIsCreating(true)}>
              <Trans>Create link</Trans>
            </Button>
          )
        }
      />
      <div className="mb-4 w-full sm:w-48">
        <Select
          aria-label={t`Status`}
          value={status}
          onChange={(event) => setStatus(event.target.value as PaymentLinkStatus | "")}
        >
          <option value="">{t`Any status`}</option>
          {(Object.keys(labels.status) as PaymentLinkStatus[]).map((key) => (
            <option key={key} value={key}>
              {labels.status[key]}
            </option>
          ))}
        </Select>
      </div>
      <Table label={t`Payment links`}>
        <TableHead>
          <tr>
            <Th>
              <Trans>Customer</Trans>
            </Th>
            <Th>
              <Trans>Plan</Trans>
            </Th>
            <Th align="end">
              <Trans>Price</Trans>
            </Th>
            <Th>
              <Trans>Billing</Trans>
            </Th>
            <Th>
              <Trans>Valid until</Trans>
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
            columns={7}
            isLoading={links.isPending}
            error={links.error}
            isEmpty={items.length === 0}
            emptyIcon={Link2}
            emptyTitle={t`No payment links yet`}
            emptyDescription={t`Create a link to send a quote that the customer pays by card.`}
          />
          {items.map((link) => (
            <TableRow key={link.id}>
              <Td className="break-words font-medium">
                <CustomerName id={link.customerId} />
              </Td>
              <Td className="break-words">{names.plan(link.quote.planId)}</Td>
              <Td align="end" className="whitespace-nowrap tabular-nums">
                {formatMoney(link.quote.amount, link.quote.currency, i18n.locale)}
              </Td>
              <Td className="whitespace-nowrap text-muted-foreground">
                {link.quote.interval === null
                  ? labels.term[link.quote.term]
                  : `${labels.term[link.quote.term]}, ${labels.interval[link.quote.interval]}`}
              </Td>
              <Td className="whitespace-nowrap">{formatDate(link.expiresAt)}</Td>
              <Td>
                <Badge tone={STATUS_TONE[link.status]} hasGlyph>
                  {labels.status[link.status]}
                </Badge>
              </Td>
              <Td align="end" className="whitespace-nowrap">
                {canManageOn("payment_links:manage", link.productId) && link.status === "open" && (
                  <>
                    <Button variant="ghost" size="sm" onClick={() => setResending(link)}>
                      <Trans>Resend</Trans>
                    </Button>
                    <Button variant="ghost" size="sm" onClick={() => setCanceling(link)}>
                      <Trans>Cancel</Trans>
                    </Button>
                  </>
                )}
              </Td>
            </TableRow>
          ))}
        </tbody>
      </Table>
      <LoadMore list={links} />
      <CreateLinkDialog open={isCreating} onClose={() => setIsCreating(false)} />
      <Dialog
        open={resend.data !== undefined}
        onClose={() => resend.reset()}
        title={t`Link sent again`}
        description={t`The contact got a new link by email. The previous one no longer works.`}
      >
        {resend.data && <LinkShownOnce created={resend.data} onDone={() => resend.reset()} />}
      </Dialog>
      <ConfirmDialog
        open={resending !== null}
        onClose={() => {
          setResending(null);
          resend.reset();
        }}
        title={t`Send this payment link again?`}
        description={t`The contact gets a new link by email and the previous one stops working.`}
        confirmLabel={t`Resend link`}
        onConfirm={() => resending && resend.mutate(resending)}
        isPending={resend.isPending}
        error={resend.error}
      />
      <ConfirmDialog
        open={canceling !== null}
        onClose={() => setCanceling(null)}
        title={t`Cancel this payment link?`}
        description={t`The customer can no longer pay with it. A payment already in progress is still honored.`}
        confirmLabel={t`Cancel link`}
        onConfirm={() => canceling && cancel.mutate(canceling)}
        isPending={cancel.isPending}
        error={cancel.error}
      />
    </>
  );
}
