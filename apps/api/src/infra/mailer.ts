import type { Mode } from "@marquekey/contracts/primitives";
import { type ApiMessage, type Locale, resolveLocale, SOURCE_LOCALE } from "@marquekey/i18n";
import { escapeHtml } from "../emails/emails.markdown.ts";
import { brandOf, queueMail, resellerFromAddress } from "../emails/emails.queue.ts";
import { layoutHtml, layoutText, NEUTRAL_COLORS } from "../emails/emails.render.ts";
import type { Deps, Tx } from "./context.ts";
import { type MessageValues, translate } from "./i18n.ts";

export { enqueueTemplatedEmail } from "../emails/emails.queue.ts";

export interface EmailContent {
  to: string;
  locale: string | null;
  vendor: { id: string; mode: Mode } | null;
  resellerId?: string | null;
  subject: ApiMessage | string;
  lines: readonly (ApiMessage | string)[];
  values?: MessageValues;
  action: { label: ApiMessage; url: string; isSecret?: boolean };
  secrets?: readonly string[];
}

export async function enqueueEmail(tx: Tx, deps: Pick<Deps, "secrets" | "now">, content: EmailContent) {
  const locale: Locale = resolveLocale(content.locale) ?? SOURCE_LOCALE;
  const render = (message: ApiMessage | string) =>
    typeof message === "string" ? message : translate(locale, message, content.values);
  const resellerId = content.resellerId ?? null;
  const selector = resellerId === null ? undefined : { resellerId, multiple: false };
  const brand = content.vendor ? await brandOf(tx, content.vendor.id, deps.now(), selector) : null;
  const colors = brand?.colors ?? NEUTRAL_COLORS;
  const lines = content.lines.map(render);
  const label = render(content.action.label);
  const bodyHtml = [
    ...lines.map((line) => `<p style="margin:0 0 16px">${escapeHtml(line).replaceAll("\n", "<br>")}</p>`),
    `<p style="margin:24px 0 0"><a href="${escapeHtml(content.action.url)}" style="display:inline-block;background:${escapeHtml(colors.button)};color:${escapeHtml(colors.buttonText)};padding:10px 16px;border-radius:6px;text-decoration:none">${escapeHtml(label)}</a></p>`,
  ].join("\n");
  const layout = { brand, origin: null, locale };
  return queueMail(tx, deps, content.vendor, {
    to: content.to,
    subject: render(content.subject),
    text: layoutText(layout, [...lines, "", `${label}: ${content.action.url}`].join("\n")),
    html: layoutHtml(layout, bodyHtml),
    replyTo: brand?.supportEmail ?? null,
    fromName: brand?.name || null,
    ...(content.vendor === null || resellerId === null
      ? {}
      : {
          fromAddress: await resellerFromAddress(tx, content.vendor.id, resellerId, brand?.supportEmail ?? null),
        }),
    secrets: [...(content.action.isSecret ? [content.action.url] : []), ...(content.secrets ?? [])],
  });
}
