import { defineMessage } from "@marquekey/i18n";
import { z } from "zod";
import { formatNoticeDate, notice } from "../entries.ts";

const AUDIENCE = { kind: "roles", roles: ["owner", "admin", "sales"] } as const;

export const NOTICES = {
  "payment_link.paid": notice("03", {
    group: "licensing",
    description: defineMessage("A payment link was paid"),
    severity: "info",
    audience: AUDIENCE,
    defaults: { inApp: true, email: false },
    dataSchema: z.object({ paymentLinkId: z.string(), orderId: z.string(), productName: z.string() }),
    render: ({ data, subject }, _) => ({
      title: _(defineMessage("{customer} paid the link for {product}"), {
        customer: subject.name,
        product: data.productName,
      }),
      text: _(defineMessage("The order {order} is paid and the license is on its way to the customer."), {
        order: data.orderId,
      }),
      path: null,
      fields: [{ label: _(defineMessage("Order")), value: data.orderId }],
    }),
  }),
  "payment_link.expired": notice("03", {
    group: "licensing",
    description: defineMessage("A payment link expired without being paid"),
    severity: "info",
    audience: AUDIENCE,
    defaults: { inApp: true, email: false },
    dataSchema: z.object({ paymentLinkId: z.string(), productName: z.string(), expiresAt: z.string() }),
    render: ({ data, subject, locale }, _) => ({
      title: _(defineMessage("The link for {customer} to buy {product} expired"), {
        customer: subject.name,
        product: data.productName,
      }),
      text: _(defineMessage("It expired on {date}. Send a new link if the quote is still open."), {
        date: formatNoticeDate(data.expiresAt, locale),
      }),
      path: null,
      fields: [{ label: _(defineMessage("Link")), value: data.paymentLinkId }],
    }),
  }),
} as const;
