import { defineMessage } from "@marquekey/i18n";
import { z } from "zod";
import { formatNoticeDate, notice } from "../entries.ts";

const KINDS = ["issuer", "root", "distribution", "reseller"] as const;

const RESELLER_CERTIFICATE_STEPS = ["sign_in_root_app", "review_restore", "ask_vendor"] as const;

export const NOTICES = {
  "certificate.expiring": notice("01", {
    group: "trust",
    description: defineMessage("A certificate that signs your licenses is about to expire"),
    severity: ["warning", "critical"],
    audience: { kind: "permission", permission: "roots:manage" },
    defaults: { inApp: true, email: true },
    reseller: true,
    dataSchema: z.object({
      kind: z.enum(KINDS),
      productName: z.string(),
      daysLeft: z.number().int().nonnegative(),
      expiresAt: z.string(),
      resellerName: z.string().optional(),
      licensesAtRisk: z.number().int().nonnegative().optional(),
      nextStep: z.enum(RESELLER_CERTIFICATE_STEPS).optional(),
    }),
    render: ({ data, subject, locale }, _) => {
      const date = formatNoticeDate(data.expiresAt, locale);
      if (data.kind === "reseller") {
        const isOwn = data.nextStep === "ask_vendor";
        const values = {
          reseller: data.resellerName ?? "",
          product: data.productName,
          days: data.daysLeft,
          date,
          licenses: data.licensesAtRisk ?? 0,
          step: data.nextStep ?? "sign_in_root_app",
        };
        return {
          title: isOwn
            ? _(
                defineMessage(
                  "Your certificate to issue licenses of {product} expires in {days, plural, one {# day} other {# days}}",
                ),
                values,
              )
            : _(
                defineMessage(
                  "The certificate of reseller {reseller} expires in {days, plural, one {# day} other {# days}}",
                ),
                values,
              ),
          text: isOwn
            ? _(
                defineMessage(
                  "Your certificate to issue licenses of {product} expires on {date}. {licenses, plural, =0 {No license depends on it yet.} one {# license stops working if it is not renewed.} other {# licenses stop working if it is not renewed.}} Only your vendor can renew it: ask them to do it before then.",
                ),
                values,
              )
            : _(
                defineMessage(
                  "The certificate that lets {reseller} issue licenses of {product} expires on {date}. {licenses, plural, =0 {No license depends on it yet.} one {# license stops working if it is not renewed.} other {# licenses stop working if it is not renewed.}} {step, select, review_restore {Signing is paused after a restore: review the restored chain and the certificate renews on its own.} other {Sign its renewal in the root app and install it on the reseller.}}",
                ),
                values,
              ),
          path: isOwn ? null : "/sales/resellers",
          fields: [
            { label: _(defineMessage("Product")), value: subject.name },
            { label: _(defineMessage("Expires")), value: date },
          ],
        };
      }
      return {
        title: _(defineMessage("A certificate of {product} expires in {days, plural, one {# day} other {# days}}"), {
          product: data.productName,
          days: data.daysLeft,
        }),
        text: _(
          defineMessage(
            "The {kind, select, issuer {issuer} root {root} other {signing}} certificate of {product} expires on {date}. Renew it before then so activations keep working.",
          ),
          { kind: data.kind, product: data.productName, date },
        ),
        path: null,
        fields: [
          { label: _(defineMessage("Product")), value: subject.name },
          { label: _(defineMessage("Expires")), value: date },
        ],
      };
    },
  }),
} as const;
